import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { buildApp } from "./app.ts";
import { createSession } from "./auth.ts";
import { createUser } from "./users.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

/** Collects the WebSocket's messages so a test can await the next one. */
function inbox(ws: WebSocket) {
  const queue: unknown[] = [];
  const waiting: ((m: unknown) => void)[] = [];
  ws.on("message", (data) => {
    const msg = JSON.parse(data.toString());
    const w = waiting.shift();
    if (w) w(msg);
    else queue.push(msg);
  });
  return {
    next: () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise<unknown>((resolve, reject) => {
            waiting.push(resolve);
            setTimeout(() => reject(new Error("no message")), 2000);
          }),
  };
}

describe.skipIf(!DATABASE_URL)("sync notifications over WebSocket", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    pool = await freshDb();
    const userId = await createUser(pool, "me@example.com", "pw");
    token = await createSession(pool, userId, "test");
    app = await buildApp({ pool });
    url = (await app.listen({ port: 0, host: "127.0.0.1" })).replace("http", "ws") + "/sync/ws";
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });
  let url: string;

  /** Opens a device connection; resolves once open, with its message inbox. */
  const connect = (headers: Record<string, string> = { authorization: `Bearer ${token}` }) =>
    new Promise<{ ws: WebSocket } & ReturnType<typeof inbox>>((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      const box = inbox(ws);
      ws.once("open", () => resolve({ ws, ...box }));
      ws.once("error", reject);
    });

  const push = (ops: object[]) =>
    app.inject({ method: "POST", url: "/sync/push", headers: { authorization: `Bearer ${token}` }, payload: { device_id: randomUUID(), ops } });

  it("refuses a connection without a valid session", async () => {
    await expect(connect({})).rejects.toThrow(/401/);
    await expect(connect({ authorization: "Bearer nope" })).rejects.toThrow(/401/);
  });

  it("sends the current seq on connect and the latest seq after every push commit", async () => {
    const laptop = await connect();
    const desktop = await connect();
    expect(await laptop.next()).toEqual({ type: "seq", seq: 0 });
    await desktop.next();

    const res = await push([
      {
        op_id: randomUUID(),
        entity: "todo",
        kind: "create",
        id: randomUUID(),
        fields: { title: "Hi", sort_key: "a0" },
      },
    ]);
    const { seq } = res.json();
    expect(seq).toBeGreaterThan(0);
    expect(await laptop.next()).toEqual({ type: "seq", seq });
    expect(await desktop.next()).toEqual({ type: "seq", seq });
    laptop.ws.terminate();
    desktop.ws.terminate();
  });

  const closed = (ws: WebSocket) => new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));

  it("closes the sockets of a session when it is revoked, and leaves other sessions' sockets open", async () => {
    const userId = await createUser(pool, "other@example.com", "pw");
    const doomed = await createSession(pool, userId, "leaked");
    const kept = await createSession(pool, userId, "kept");
    const leaked = await connect({ authorization: `Bearer ${doomed}` });
    const keeper = await connect({ authorization: `Bearer ${kept}` });
    const sessions = (
      await app.inject({ method: "GET", url: "/auth/sessions", headers: { authorization: `Bearer ${kept}` } })
    ).json() as { id: string; device_name: string }[];
    const leakedId = sessions.find((s) => s.device_name === "leaked")!.id;

    const gone = closed(leaked.ws);
    const res = await app.inject({
      method: "DELETE",
      url: `/auth/sessions/${leakedId}`,
      headers: { authorization: `Bearer ${kept}` },
    });
    expect(res.statusCode).toBe(204);
    expect(await gone).toBe(4401);
    expect(keeper.ws.readyState).toBe(WebSocket.OPEN);
    keeper.ws.terminate();
  });

  it("closes the socket on logout", async () => {
    const userId = await createUser(pool, "logout@example.com", "pw");
    const t = await createSession(pool, userId, "phone");
    const c = await connect({ authorization: `Bearer ${t}` });
    const gone = closed(c.ws);
    await app.inject({ method: "POST", url: "/auth/logout", headers: { authorization: `Bearer ${t}` } });
    expect(await gone).toBe(4401);
  });

  it("closes the socket when its session expires", async () => {
    const userId = await createUser(pool, "expiry@example.com", "pw");
    const t = await createSession(pool, userId, "old");
    const quick = await buildApp({ pool, socketRecheckMs: 50 });
    const quickUrl = (await quick.listen({ port: 0, host: "127.0.0.1" })).replace("http", "ws") + "/sync/ws";
    try {
      const ws = new WebSocket(quickUrl, { headers: { authorization: `Bearer ${t}` } });
      await new Promise((r) => ws.once("open", r));
      const gone = closed(ws);
      await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", [userId]);
      expect(await gone).toBe(4401);
    } finally {
      await quick.close();
    }
  });

  it("drops a client that sends an oversized message", async () => {
    const c = await connect();
    const gone = closed(c.ws);
    c.ws.send("x".repeat(10_000));
    expect(await gone).toBe(1009);
  });
});
