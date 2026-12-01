import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { MemoryStorage, SyncEngine, httpTransport, type SocketLike, type Transport } from "@todo/core";
import { buildApp } from "./app.ts";
import { createSession } from "./auth.ts";
import { createUser } from "./users.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

// The core sync engine against the real server: two devices, one of them offline.

describe.skipIf(!DATABASE_URL)("client sync engine against the server", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let baseUrl: string;
  let token: string;
  /** Each device signs in with its own session. */
  let laptopToken: string;
  let desktopToken: string;

  beforeAll(async () => {
    pool = await freshDb();
    const userId = await createUser(pool, "me@example.com", "pw");
    token = await createSession(pool, userId, "test");
    laptopToken = await createSession(pool, userId, "laptop");
    desktopToken = await createSession(pool, userId, "desktop");
    app = await buildApp({ pool });
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  /** A device with its own local store and a switch to cut its network. */
  function device(token: string) {
    const storage = new MemoryStorage();
    let http = httpTransport({ baseUrl, token });
    let online = true;
    const guard = <T>(f: () => Promise<T>) => (online ? f() : Promise.reject(new Error("offline")));
    let holds: { pushed: () => void; gate: Promise<void> }[] = [];
    let loseResponses = 0;
    const transport: Transport = {
      push: async (ops, deviceId) => {
        const hold = holds.shift();
        if (hold) {
          hold.pushed();
          await hold.gate;
        }
        const res = await guard(() => http.push(ops, deviceId));
        if (loseResponses > 0) {
          loseResponses--;
          throw new Error("connection reset"); // the server applied the push; its answer never arrived
        }
        return res;
      },
      pull: (s) => guard(() => http.pull(s)),
    };
    const d = {
      engine: new SyncEngine({ storage, transport }),
      /** Quits and reopens the app: a new engine over the same local database. */
      restart: () => {
        d.engine.stop();
        d.engine = new SyncEngine({ storage, transport });
      },
      /** Signs in again to the same account: a new session, the local database (and outbox) kept. */
      signInAgain: (newToken: string) => {
        http = httpTransport({ baseUrl, token: newToken });
        d.restart();
      },
      setOnline: (v: boolean) => (online = v),
      /** Holds the next push before it reaches the server: `pushed` resolves once it is in flight. */
      holdNextPush: () => {
        let pushed!: () => void;
        let release!: () => void;
        const started = new Promise<void>((r) => (pushed = r));
        holds.push({ pushed, gate: new Promise<void>((r) => (release = r)) });
        return { pushed: started, release };
      },
      /** The next push reaches the server, but its response is lost. */
      loseNextResponse: () => loseResponses++,
      storage,
      todo: (id: string) => storage.transaction((tx) => tx.getRow("todos", id)),
      outbox: () => storage.transaction((tx) => tx.outbox()),
    };
    return d;
  }

  let laptop: ReturnType<typeof device>;
  let desktop: ReturnType<typeof device>;
  beforeEach(async () => {
    laptop = device(laptopToken);
    desktop = device(desktopToken);
    await laptop.engine.sync();
    await desktop.engine.sync();
  });

  it("a todo created on one device reaches the other", async () => {
    const id = await laptop.engine.createTodo({ title: "Buy milk", date: "2026-12-01", sort_key: "a0" });
    await laptop.engine.sync();
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ title: "Buy milk", version: 1 });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("offline edits merge field by field with the other device's changes", async () => {
    const id = await laptop.engine.createTodo({ title: "Report", date: "2026-12-01", sort_key: "a0" });
    await laptop.engine.sync();
    await desktop.engine.sync();

    desktop.setOnline(false);
    await desktop.engine.editTodo(id, { description: "draft" });
    await desktop.engine.editTodo(id, { description: "final" }); // same field twice, offline
    await desktop.engine.moveTodo(id, { date: "2026-12-03", sort_key: "a0" });
    await expect(desktop.engine.sync()).rejects.toThrow(/offline/);

    await laptop.engine.toggleDone(id);
    await laptop.engine.moveTodo(id, { date: "2026-12-02", sort_key: "a0" });
    await laptop.engine.sync();

    desktop.setOnline(true);
    await desktop.engine.sync();
    await laptop.engine.sync();

    // Description: only the desktop changed it. Date: the laptop's change came first, so it wins.
    const expected = { description: "final", date: "2026-12-02", done: true };
    expect(await desktop.todo(id)).toMatchObject(expected);
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
    expect(await desktop.outbox()).toEqual([]);
  });

  it("a delete made offline wins over the other device's edit", async () => {
    const id = await laptop.engine.createTodo({ title: "Old", sort_key: "a0" });
    await laptop.engine.sync();
    await desktop.engine.sync();

    desktop.setOnline(false);
    await desktop.engine.deleteTodo(id);
    await laptop.engine.editTodo(id, { title: "Renamed" });
    await laptop.engine.sync();
    desktop.setOnline(true);
    await desktop.engine.sync();
    await laptop.engine.sync();
    expect((await laptop.todo(id))!.deleted_at).not.toBeNull();
  });

  it("creating, editing and deleting a category while offline syncs in order", async () => {
    desktop.setOnline(false);
    const cat = await desktop.engine.createCategory({ name: "Work", color: "#112233" });
    const id = await desktop.engine.createTodo({ title: "Plan", sort_key: "a0", category_id: cat });
    await desktop.engine.editTodo(id, { description: "q1" }); // folds into the create
    await desktop.engine.deleteCategory(cat);
    desktop.setOnline(true);
    await desktop.engine.sync();
    await laptop.engine.sync();
    expect(await laptop.todo(id)).toMatchObject({ title: "Plan", description: "q1", category_id: null });
  });

  it("quick successive edits to a new todo all land, each made while the previous op was in flight", async () => {
    const id = await laptop.engine.createTodo({ title: "New", sort_key: "a0" });
    const createPush = laptop.holdNextPush();
    const syncing = laptop.engine.sync();
    await createPush.pushed;
    await laptop.engine.editTodo(id, { description: "one" }); // U1, made before the create reached the server

    const u1Push = laptop.holdNextPush();
    createPush.release();
    await u1Push.pushed;
    await laptop.engine.editTodo(id, { description: "two" }); // U2, made while U1 is in flight
    u1Push.release();
    await syncing;
    await laptop.engine.sync();

    expect(await laptop.outbox()).toEqual([]);
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ description: "two" });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("an edit the server can't store is rejected alone, reverted locally, and later edits still sync", async () => {
    const id = await laptop.engine.createTodo({ title: "Run", sort_key: "a0" });
    await laptop.engine.sync();
    // Simulates an op queued by an older client that didn't bound duration_min.
    const http = httpTransport({ baseUrl, token });
    const op = { op_id: crypto.randomUUID(), entity: "todo", kind: "update", id, base_version: 1, fields: { duration_min: 3_000_000_000 } };
    const res = await http.push([op as never], crypto.randomUUID());
    expect(res.results[0]).toMatchObject({ status: "rejected" });

    await laptop.engine.editTodo(id, { description: "still syncs" });
    await laptop.engine.sync();
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ description: "still syncs", duration_min: null });
  });

  it("a retry after a lost response keeps the edits made while the lost push was in flight", async () => {
    const id = await laptop.engine.createTodo({ title: "New", sort_key: "a0" });
    await laptop.engine.sync();
    await laptop.engine.editTodo(id, { title: "Renamed once" });
    const renamePush = laptop.holdNextPush();
    laptop.loseNextResponse();
    const lost = laptop.engine.sync();
    await renamePush.pushed;
    await laptop.engine.editTodo(id, { title: "Renamed twice" }); // made while the first rename is in flight
    renamePush.release();
    await expect(lost).rejects.toThrow();
    await laptop.engine.editTodo(id, { description: "after the failure" }); // made before the retry

    await laptop.engine.sync();
    await laptop.engine.sync();
    expect(await laptop.outbox()).toEqual([]);
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ title: "Renamed twice", description: "after the failure" });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("a new todo renamed while its create was in flight keeps the rename after a lost response", async () => {
    const id = await laptop.engine.createTodo({ title: "New", sort_key: "a0" });
    const createPush = laptop.holdNextPush();
    laptop.loseNextResponse();
    const lost = laptop.engine.sync();
    await createPush.pushed;
    await laptop.engine.editTodo(id, { title: "Renamed" });
    createPush.release();
    await expect(lost).rejects.toThrow();

    await laptop.engine.sync();
    expect(await laptop.outbox()).toEqual([]);
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ title: "Renamed" });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("an edit made offline after a restart lands although the push before the restart lost its response", async () => {
    const id = await laptop.engine.createTodo({ title: "New", sort_key: "a0" });
    await laptop.engine.sync();
    await laptop.engine.editTodo(id, { title: "Renamed" });
    laptop.loseNextResponse(); // the server applies the rename; the app never hears back
    await expect(laptop.engine.sync()).rejects.toThrow();

    laptop.restart();
    laptop.setOnline(false);
    await laptop.engine.editTodo(id, { title: "Renamed again", description: "after the restart" });
    laptop.setOnline(true);
    await laptop.engine.sync();
    await laptop.engine.sync();

    expect(await laptop.outbox()).toEqual([]);
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ title: "Renamed again", description: "after the restart" });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("an edit queued behind a lost push lands even when a notice pull fetched the row before the replay", async () => {
    const id = await laptop.engine.createTodo({ title: "New", sort_key: "a0" });
    await laptop.engine.sync();
    await laptop.engine.editTodo(id, { title: "First" });
    laptop.loseNextResponse();
    await expect(laptop.engine.sync()).rejects.toThrow();
    await laptop.engine.editTodo(id, { title: "Second" }); // queued behind the unanswered push

    await laptop.engine.pull(); // a WebSocket notice: the row arrives at the version our push made
    await laptop.engine.sync();
    await laptop.engine.sync();

    expect(await laptop.outbox()).toEqual([]);
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ title: "Second" });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("an edit queued before signing in again lands although the push before it lost its response", async () => {
    const id = await laptop.engine.createTodo({ title: "New", sort_key: "a0" });
    await laptop.engine.sync();
    await laptop.engine.editTodo(id, { title: "Renamed" });
    laptop.loseNextResponse(); // applied under the old session; the app never hears back
    await expect(laptop.engine.sync()).rejects.toThrow();
    laptop.setOnline(false);
    await laptop.engine.editTodo(id, { title: "Renamed again" });

    // The session expired; the user signs in again (same account, so local data is kept).
    const userId = (await pool.query<{ id: string }>("SELECT id FROM users")).rows[0]!.id;
    laptop.signInAgain(await createSession(pool, userId, "laptop"));
    laptop.setOnline(true);
    await laptop.engine.sync();
    await laptop.engine.sync();

    expect(await laptop.outbox()).toEqual([]);
    await desktop.engine.sync();
    expect(await desktop.todo(id)).toMatchObject({ title: "Renamed again" });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("another device's newer change to a field still wins over this device's stale edit of it", async () => {
    const id = await laptop.engine.createTodo({ title: "New", sort_key: "a0" });
    await laptop.engine.sync();
    await laptop.engine.editTodo(id, { title: "Mine" });
    await laptop.engine.sync();
    await desktop.engine.sync();

    laptop.setOnline(false);
    await laptop.engine.editTodo(id, { title: "Mine again", description: "kept" });
    await desktop.engine.editTodo(id, { title: "Theirs" });
    await desktop.engine.sync();
    laptop.setOnline(true);
    await laptop.engine.sync();
    await desktop.engine.sync();

    expect(await desktop.todo(id)).toMatchObject({ title: "Theirs", description: "kept" });
    expect(await laptop.todo(id)).toEqual(await desktop.todo(id));
  });

  it("an op the server rejected is still reverted locally when the rejection got lost", async () => {
    const id = await laptop.engine.createTodo({ title: "Run", sort_key: "a0" });
    await laptop.engine.sync();
    // An op queued by an older client that didn't bound duration_min, already applied locally.
    await laptop.storage.transaction(async (tx) => {
      const row = (await tx.getRow("todos", id))!;
      await tx.putRow("todos", { ...row, duration_min: 3_000_000_000 });
      await tx.appendOp({ op_id: crypto.randomUUID(), entity: "todo", kind: "update", id, base_version: row.version, fields: { duration_min: 3_000_000_000 } });
    });
    const rejected: unknown[] = [];
    laptop.engine.onRejected((e) => rejected.push(e));
    laptop.loseNextResponse();
    await expect(laptop.engine.sync()).rejects.toThrow();

    await laptop.engine.sync();
    expect(rejected).toHaveLength(1);
    expect(await laptop.outbox()).toEqual([]);
    expect(await laptop.todo(id)).toMatchObject({ duration_min: null });
  });

  it("a WebSocket notice makes the other device pull within moments", async () => {
    const wsUrl = baseUrl.replace("http", "ws") + "/sync/ws";
    const openSocket = () =>
      new WebSocket(wsUrl, { headers: { authorization: `Bearer ${token}` } }) as unknown as SocketLike;
    const pulled = new Promise<void>((resolve) =>
      desktop.engine.onChange((e) => {
        if (e.source === "pull") resolve();
      }),
    );
    desktop.engine.start({ openSocket });
    try {
      await new Promise((r) => setTimeout(r, 100)); // let the socket connect
      const id = await laptop.engine.createTodo({ title: "Ping", sort_key: "a0" });
      await laptop.engine.sync();
      await pulled;
      expect(await desktop.todo(id)).toMatchObject({ title: "Ping" });
    } finally {
      desktop.engine.stop();
    }
  });
});
