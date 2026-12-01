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
});
