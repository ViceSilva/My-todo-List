import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

const CODE = "let-me-in-please";
const PASSWORD = "correct horse battery staple";

describe.skipIf(!DATABASE_URL)("account creation over HTTP", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = await freshDb();
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });
  beforeEach(async () => {
    await app?.close();
    app = await buildApp({ pool, signupCode: CODE, registerRateLimit: { max: 50, timeWindowMs: 60_000 } });
  });

  const register = (body: Record<string, unknown>) => app.inject({ method: "POST", url: "/auth/register", payload: body });
  const valid = (over: Record<string, unknown> = {}) => ({
    email: `${randomUUID()}@example.com`,
    password: PASSWORD,
    signup_code: CODE,
    ...over,
  });
  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  it("creates an account and returns a working session token", async () => {
    const body = valid({ device_name: "laptop" });
    const res = await register(body);
    expect(res.statusCode).toBe(201);
    const { token } = res.json();
    const me = await app.inject({ method: "GET", url: "/me", headers: auth(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email: body.email });
  });

  it("lets the new account sign in again with its password", async () => {
    const body = valid();
    await register(body);
    const res = await app.inject({ method: "POST", url: "/auth/login", payload: { email: body.email, password: PASSWORD } });
    expect(res.statusCode).toBe(200);
  });

  it("rejects a wrong sign-up code with 403 and creates nothing", async () => {
    const body = valid({ signup_code: "nope" });
    expect((await register(body)).statusCode).toBe(403);
    const { rowCount } = await pool.query("SELECT 1 FROM users WHERE email = $1", [body.email]);
    expect(rowCount).toBe(0);
  });

  it("is disabled (404) when no sign-up code is configured", async () => {
    await app.close();
    app = await buildApp({ pool });
    expect((await register(valid())).statusCode).toBe(404);
  });

  it("answers 409 for a taken email, whatever its case", async () => {
    const body = valid();
    expect((await register(body)).statusCode).toBe(201);
    const again = await register({ ...body, email: body.email.toUpperCase() });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "email_taken" });
  });

  it("rejects a password under 12 characters with 400", async () => {
    expect((await register(valid({ password: "short" }))).statusCode).toBe(400);
  });

  it("rejects a malformed email with 400", async () => {
    expect((await register(valid({ email: "nope" }))).statusCode).toBe(400);
  });

  it("rate-limits attempts", async () => {
    await app.close();
    app = await buildApp({ pool, signupCode: CODE, registerRateLimit: { max: 2, timeWindowMs: 60_000 } });
    await register(valid({ signup_code: "bad" }));
    await register(valid({ signup_code: "bad" }));
    expect((await register(valid())).statusCode).toBe(429);
  });

  it("keeps one user's todos invisible to another", async () => {
    const a = (await register(valid())).json().token as string;
    const b = (await register(valid())).json().token as string;
    const id = randomUUID();
    const push = await app.inject({
      method: "POST",
      url: "/sync/push",
      headers: auth(a),
      payload: {
        device_id: randomUUID(),
        ops: [{ op_id: randomUUID(), entity: "todo", kind: "create", id, fields: { title: "Secret", date: "2026-11-30", sort_key: "a0" } }],
      },
    });
    expect(push.statusCode, push.body).toBe(200);

    const pulledA = (await app.inject({ method: "GET", url: "/sync/pull?since=0", headers: auth(a) })).json();
    const pulledB = (await app.inject({ method: "GET", url: "/sync/pull?since=0", headers: auth(b) })).json();
    expect(pulledA.todos.map((t: { id: string }) => t.id)).toContain(id);
    expect(pulledB.todos).toEqual([]);
  });
});
