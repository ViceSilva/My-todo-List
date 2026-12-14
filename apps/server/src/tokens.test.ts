import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { addDays, today } from "@todo/core";
import { buildApp } from "./app.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

const PASSWORD = "correct horse battery staple";

describe.skipIf(!DATABASE_URL)("MCP tokens over HTTP", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = await freshDb();
    app = await buildApp({ pool, signupCode: "code", registerRateLimit: { max: 50, timeWindowMs: 60_000 } });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  const day = (n: number) => addDays(today(new Date()), n);

  async function newUser(): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: `${randomUUID()}@example.com`, password: PASSWORD, signup_code: "code" },
    });
    return res.json().token;
  }
  const create = (device: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/auth/tokens", headers: auth(device), payload: body });

  it("creates a token that works as the same account, and lists it without the secret", async () => {
    const device = await newUser();
    const res = await create(device, { name: "Claude Code", expires_on: day(30) });
    expect(res.statusCode).toBe(201);
    const made = res.json();
    expect(made).toMatchObject({ name: "Claude Code", expires_on: day(30), expired: false });

    const me = await app.inject({ method: "GET", url: "/me", headers: auth(made.token) });
    expect(me.statusCode).toBe(200);
    const deviceMe = await app.inject({ method: "GET", url: "/me", headers: auth(device) });
    expect(me.json()).toEqual(deviceMe.json());

    const list = await app.inject({ method: "GET", url: "/auth/tokens", headers: auth(device) });
    expect(list.json()).toHaveLength(1);
    expect(list.json()[0]).toMatchObject({ id: made.id, name: "Claude Code" });
    expect(JSON.stringify(list.json())).not.toContain(made.token);
  });

  it("keeps tokens out of the device session list, and only shows a user their own", async () => {
    const a = await newUser();
    const b = await newUser();
    await create(a, { name: "mine", expires_on: day(5) });
    const sessions = await app.inject({ method: "GET", url: "/auth/sessions", headers: auth(a) });
    expect(sessions.json().every((s: { device_name: string | null }) => s.device_name !== "mine")).toBe(true);
    const other = await app.inject({ method: "GET", url: "/auth/tokens", headers: auth(b) });
    expect(other.json()).toEqual([]);
  });

  it("refuses token and session management to an MCP token", async () => {
    const device = await newUser();
    const { token, id } = (await create(device, { name: "agent", expires_on: day(5) })).json();
    for (const [method, url] of [
      ["GET", "/auth/tokens"],
      ["POST", "/auth/tokens"],
      ["PATCH", `/auth/tokens/${id}`],
      ["DELETE", `/auth/tokens/${id}`],
      ["GET", "/auth/sessions"],
      ["DELETE", `/auth/sessions/${randomUUID()}`],
    ] as const) {
      const res = await app.inject({ method, url, headers: auth(token), payload: method === "GET" || method === "DELETE" ? undefined : { name: "x", expires_on: day(1) } });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("validates the name and the expiry window", async () => {
    const device = await newUser();
    expect((await create(device, { name: "  ", expires_on: day(5) })).statusCode).toBe(400);
    expect((await create(device, { name: "x", expires_on: "soon" })).statusCode).toBe(400);
    expect((await create(device, { name: "x", expires_on: day(-1) })).statusCode).toBe(400);
    expect((await create(device, { name: "x", expires_on: day(366) })).statusCode).toBe(400);
    expect((await create(device, { name: "x", expires_on: day(0) })).statusCode).toBe(201);
    expect((await create(device, { name: "x", expires_on: day(365) })).statusCode).toBe(201);
  });

  it("changes the expiry, and an expired token works again once its date is moved", async () => {
    const device = await newUser();
    const { token, id } = (await create(device, { name: "agent", expires_on: day(5) })).json();
    await pool.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE id = $1", [id]);

    expect((await app.inject({ method: "GET", url: "/me", headers: auth(token) })).statusCode).toBe(401);
    const listed = (await app.inject({ method: "GET", url: "/auth/tokens", headers: auth(device) })).json();
    expect(listed[0]).toMatchObject({ id, expired: true });

    const patch = await app.inject({ method: "PATCH", url: `/auth/tokens/${id}`, headers: auth(device), payload: { expires_on: day(10) } });
    expect(patch.statusCode).toBe(200);
    expect(patch.json()).toMatchObject({ expires_on: day(10), expired: false });
    expect((await app.inject({ method: "GET", url: "/me", headers: auth(token) })).statusCode).toBe(200);

    const bad = await app.inject({ method: "PATCH", url: `/auth/tokens/${id}`, headers: auth(device), payload: { expires_on: day(-2) } });
    expect(bad.statusCode).toBe(400);
  });

  it("does not slide a token's expiry when it is used", async () => {
    const device = await newUser();
    const { token, id } = (await create(device, { name: "agent", expires_on: day(5) })).json();
    const before = await pool.query("SELECT expires_at FROM sessions WHERE id = $1", [id]);
    await app.inject({ method: "GET", url: "/me", headers: auth(token) });
    const after = await pool.query("SELECT expires_at, last_used_at FROM sessions WHERE id = $1", [id]);
    expect(after.rows[0].expires_at).toEqual(before.rows[0].expires_at);
  });

  it("expires at the end of the chosen day in Chile time", async () => {
    const device = await newUser();
    const { id } = (await create(device, { name: "agent", expires_on: day(3) })).json();
    const { rows } = await pool.query(
      "SELECT to_char(expires_at AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD HH24:MI:SS') AS local FROM sessions WHERE id = $1",
      [id],
    );
    expect(rows[0].local).toBe(`${day(4)} 00:00:00`);
  });

  it("deletes a token so it stops working, and 404s for unknown or other users' tokens", async () => {
    const device = await newUser();
    const other = await newUser();
    const { token, id } = (await create(device, { name: "agent", expires_on: day(5) })).json();

    const foreign = await app.inject({ method: "DELETE", url: `/auth/tokens/${id}`, headers: auth(other) });
    expect(foreign.statusCode).toBe(404);
    expect((await app.inject({ method: "PATCH", url: `/auth/tokens/${id}`, headers: auth(other), payload: { expires_on: day(9) } })).statusCode).toBe(404);

    expect((await app.inject({ method: "DELETE", url: `/auth/tokens/${id}`, headers: auth(device) })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/me", headers: auth(token) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/auth/tokens", headers: auth(device) })).json()).toEqual([]);
    expect((await app.inject({ method: "DELETE", url: `/auth/tokens/${id}`, headers: auth(device) })).statusCode).toBe(404);
  });

  it("does not let the token endpoints touch device sessions", async () => {
    const device = await newUser();
    const { rows } = await pool.query("SELECT id FROM sessions WHERE kind = 'device' ORDER BY created_at DESC LIMIT 1");
    const res = await app.inject({ method: "DELETE", url: `/auth/tokens/${rows[0].id}`, headers: auth(device) });
    expect(res.statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/me", headers: auth(device) })).statusCode).toBe(200);
  });
});
