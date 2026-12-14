import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { createUser, EmailTakenError } from "./users.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

const EMAIL = "me@example.com";
const PASSWORD = "correct horse battery staple";

describe.skipIf(!DATABASE_URL)("auth over HTTP", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = await freshDb();
    await createUser(pool, EMAIL, PASSWORD);
  });
  afterAll(() => pool?.end());
  beforeEach(async () => {
    await app?.close();
    app = await buildApp({ pool, loginRateLimit: { max: 3, timeWindowMs: 60_000 } });
  });

  const login = (body: unknown) => app.inject({ method: "POST", url: "/auth/login", payload: body as object });
  const me = (token?: string) =>
    app.inject({ method: "GET", url: "/me", headers: token ? { authorization: `Bearer ${token}` } : {} });

  async function signIn(device = "test"): Promise<string> {
    const res = await login({ email: EMAIL, password: PASSWORD, device_name: device });
    expect(res.statusCode).toBe(200);
    return res.json().token;
  }

  it("issues a session token that authenticates later requests", async () => {
    const token = await signIn();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits, base64url
    const res = await me(token);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ email: EMAIL });
  });

  it("accepts the email in any case", async () => {
    const res = await login({ email: EMAIL.toUpperCase(), password: PASSWORD });
    expect(res.statusCode).toBe(200);
  });

  it("rejects requests without a valid session", async () => {
    expect((await me()).statusCode).toBe(401);
    expect((await me("not-a-real-token")).statusCode).toBe(401);
  });

  it("gives the same generic error for a wrong password and an unknown email", async () => {
    const wrongPassword = await login({ email: EMAIL, password: "nope" });
    const unknownEmail = await login({ email: "who@example.com", password: PASSWORD });
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknownEmail.json());
  });

  it("rejects a malformed body with 400", async () => {
    const res = await login({ email: "not-an-email" });
    expect(res.statusCode).toBe(400);
  });

  it("rate-limits login attempts", async () => {
    for (let i = 0; i < 3; i++) await login({ email: EMAIL, password: "nope" });
    const res = await login({ email: EMAIL, password: PASSWORD });
    expect(res.statusCode).toBe(429);
  });

  it("logout revokes only the current device's session", async () => {
    const laptop = await signIn("laptop");
    const desktop = await signIn("desktop");
    const res = await app.inject({ method: "POST", url: "/auth/logout", headers: { authorization: `Bearer ${laptop}` } });
    expect(res.statusCode).toBe(204);
    expect((await me(laptop)).statusCode).toBe(401);
    expect((await me(desktop)).statusCode).toBe(200);
  });

  it("lists sessions and revokes another device by id", async () => {
    const phone = await signIn("phone");
    const admin = await signIn("admin");
    const auth = { authorization: `Bearer ${admin}` };
    const list = await app.inject({ method: "GET", url: "/auth/sessions", headers: auth });
    expect(list.statusCode).toBe(200);
    const sessions: { id: string; device_name: string; current: boolean }[] = list.json();
    expect(sessions.find((s) => s.current)?.device_name).toBe("admin");
    const target = sessions.find((s) => s.device_name === "phone" && !s.current)!;
    const del = await app.inject({ method: "DELETE", url: `/auth/sessions/${target.id}`, headers: auth });
    expect(del.statusCode).toBe(204);
    expect((await me(phone)).statusCode).toBe(401);
    expect((await me(admin)).statusCode).toBe(200);
  });

  it("reports health without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
  });
});

describe.skipIf(!DATABASE_URL)("createUser", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = await freshDb();
  });
  afterAll(() => pool?.end());

  it("allows several accounts but refuses a duplicate email in any case", async () => {
    await createUser(pool, "one@example.com", "long enough password");
    await createUser(pool, "two@example.com", "long enough password");
    await expect(createUser(pool, "ONE@example.com", "long enough password")).rejects.toBeInstanceOf(EmailTakenError);
  });
});
