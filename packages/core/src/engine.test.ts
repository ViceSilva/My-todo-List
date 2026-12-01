import { describe, expect, it } from "vitest";
import { MemoryStorage } from "./memoryStorage.ts";
import { SyncEngine, type Transport } from "./engine.ts";
import { PUSH_MAX_OPS, type Op, type OpResult, type PullResponse, type PushResponse } from "./sync.ts";
import type { Todo } from "./schemas.ts";

/** Records pushes; acks every op as applied. Pull returns whatever the test queued. */
function fakeServer() {
  const pushes: Op[][] = [];
  /** The device id sent with each push. */
  const devices: string[] = [];
  const pulls: number[] = [];
  let next: PullResponse = { seq: 0, categories: [], series: [], todos: [] };
  let offline = false;
  let gate: Promise<void> | null = null;
  let respond: (op: Op) => Partial<OpResult> = () => ({});
  const transport: Transport = {
    async push(ops, deviceId): Promise<PushResponse> {
      if (offline) throw new Error("offline");
      if (ops.length > PUSH_MAX_OPS) throw new Error("400 too many ops");
      pushes.push(ops);
      devices.push(deviceId);
      if (gate) await gate;
      return { seq: 1, results: ops.map((o) => ({ op_id: o.op_id, status: "applied" as const, ...respond(o) })) };
    },
    async pull(since) {
      if (offline) throw new Error("offline");
      pulls.push(since);
      const r = next;
      next = { seq: r.seq, categories: [], series: [], todos: [] };
      return r;
    },
  };
  return {
    transport,
    pushes,
    devices,
    pulls,
    serve: (r: Partial<PullResponse> & { seq: number }) => {
      next = { categories: [], series: [], todos: [], ...r };
    },
    setOffline: (v: boolean) => {
      offline = v;
    },
    /** Overrides parts of each op's result (status, versions …); default: plain `applied`. */
    respondWith: (f: (op: Op) => Partial<OpResult>) => {
      respond = f;
    },
    /** Holds the next pushes until the returned function is called. */
    holdPushes: () => {
      let release!: () => void;
      gate = new Promise((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
  };
}

function setup() {
  const storage = new MemoryStorage();
  const server = fakeServer();
  const engine = new SyncEngine({ storage, transport: server.transport });
  return { storage, server, engine };
}

describe("local writes", () => {
  it("createTodo shows the todo at once and queues a create op that sync pushes", async () => {
    const { storage, server, engine } = setup();
    const id = await engine.createTodo({ title: "Buy milk", date: "2026-12-01", sort_key: "a0" });

    const row = await storage.transaction((tx) => tx.getRow("todos", id));
    expect(row).toMatchObject({ id, title: "Buy milk", date: "2026-12-01", done: false, version: 0, seq: 0 });
    expect(await storage.transaction((tx) => tx.outbox())).toHaveLength(1);

    await engine.sync();
    expect(server.pushes).toHaveLength(1);
    expect(server.pushes[0]![0]).toMatchObject({ entity: "todo", kind: "create", id, fields: { title: "Buy milk" } });
    expect(await storage.transaction((tx) => tx.outbox())).toEqual([]);
  });
});

const TODO_ID = "00000000-0000-4000-8000-000000000001";
const SERIES_ID = "00000000-0000-4000-8000-0000000000a1";

/** A todo as the server would send it in a pull. */
function serverTodo(over: Partial<Todo> = {}): Todo {
  return {
    id: TODO_ID,
    version: 3,
    field_versions: { title: { version: 2, by: "server" }, done: { version: 3, by: "server" } },
    seq: 10,
    deleted_at: null,
    title: "From server",
    description: null,
    start_time: null,
    duration_min: null,
    category_id: null,
    overdue_behavior: "move_forward",
    date: "2026-12-01",
    sort_key: "a0",
    done: false,
    series_id: null,
    series_date: null,
    overridden_fields: [],
    deleted_by: null,
    ...over,
  };
}

/** An engine that has pulled `todo` from the server. */
async function withTodo(todo: Todo = serverTodo()) {
  const s = setup();
  s.server.serve({ seq: 10, todos: [todo] });
  await s.engine.sync();
  return { ...s, row: () => s.storage.transaction((tx) => tx.getRow("todos", todo.id)), outbox: () => s.storage.transaction((tx) => tx.outbox()) };
}

describe("pull", () => {
  it("writes pulled rows locally and pulls from the new cursor next time", async () => {
    const { server, engine, row } = await withTodo();
    expect(await row()).toEqual(serverTodo());

    await engine.sync();
    expect(server.pulls).toEqual([0, 10]);
  });
});

describe("edits", () => {
  it("apply locally and queue ops based on the version the device last pulled", async () => {
    const { engine, row, outbox } = await withTodo();

    await engine.editTodo(TODO_ID, { description: "2%" });
    await engine.moveTodo(TODO_ID, { date: null, sort_key: "b0" });
    await engine.toggleDone(TODO_ID);

    expect(await row()).toMatchObject({ description: "2%", date: null, sort_key: "b0", done: true, version: 3 });
    const ops = await outbox();
    // Unsent updates to the same row merge, so the server never sees two edits with one base.
    expect(ops.map((o) => [o.kind, "base_version" in o && o.base_version])).toEqual([
      ["update", 3],
      ["set_done", 3],
    ]);
    expect(ops[0]).toMatchObject({ fields: { description: "2%", date: null, sort_key: "b0" } });
    expect(ops[1]).toMatchObject({ done: true });
  });

  it("deleteTodo tombstones the row locally and later actions on it are refused", async () => {
    const { engine, row } = await withTodo();
    await engine.deleteTodo(TODO_ID);
    expect(await row()).toMatchObject({ deleted_by: "user", deleted_at: expect.any(String) });
    await expect(engine.editTodo(TODO_ID, { title: "x" })).rejects.toThrow(/not found/);
  });

  it("refuses to rename a series instance and marks other edited fields as overridden", async () => {
    const { engine, row } = await withTodo(serverTodo({ series_id: SERIES_ID, series_date: "2026-12-01" }));
    await expect(engine.editTodo(TODO_ID, { title: "x" })).rejects.toThrow(/instance/);
    await engine.editTodo(TODO_ID, { description: "x", sort_key: "a1" });
    expect((await row())!.overridden_fields).toEqual(["description", "sort_key"]);
  });

  it("records a done toggle on a series instance as a user change", async () => {
    const { engine, row } = await withTodo(serverTodo({ series_id: SERIES_ID, series_date: "2026-12-01" }));
    await engine.toggleDone(TODO_ID);
    await engine.toggleDone(TODO_ID);
    expect((await row())!.overridden_fields).toEqual(["done"]);
  });
});

describe("rebase", () => {
  it("re-applies still-pending edits over the pulled rows", async () => {
    const { server, engine, row, outbox } = await withTodo();
    await engine.editTodo(TODO_ID, { description: "mine" });

    server.serve({ seq: 12, todos: [serverTodo({ title: "Renamed elsewhere", description: "theirs", version: 4, seq: 12 })] });
    await engine.pull();
    expect(await row()).toMatchObject({ title: "Renamed elsewhere", description: "mine", version: 4 });
    expect(await outbox()).toHaveLength(1);
  });

  it("keeps the outbox and the local edit while offline, and pushes them once back online", async () => {
    const { server, engine, row, outbox } = await withTodo();
    server.setOffline(true);
    await engine.editTodo(TODO_ID, { description: "offline" });
    await expect(engine.sync()).rejects.toThrow(/offline/);
    expect(await outbox()).toHaveLength(1);

    server.setOffline(false);
    server.serve({ seq: 12, todos: [serverTodo({ title: "Renamed elsewhere", version: 4, seq: 12 })] });
    await engine.sync();
    expect(server.pushes.at(-1)).toMatchObject([{ kind: "update", base_version: 3, fields: { description: "offline" } }]);
    expect(await outbox()).toEqual([]);
    expect(await row()).toMatchObject({ title: "Renamed elsewhere", version: 4 });
  });
});

describe("edits made while a push is in flight", () => {
  it("are not merged into the sent op and keep the base they were built from", async () => {
    const { server, engine, outbox } = await withTodo();
    await engine.editTodo(TODO_ID, { description: "first" });
    const release = server.holdPushes();
    const syncing = engine.sync();
    await new Promise((r) => setTimeout(r, 0));

    await engine.editTodo(TODO_ID, { description: "second" });
    server.serve({ seq: 11, todos: [serverTodo({ description: "first", version: 4, seq: 11 })] });
    release();
    await syncing;

    expect(server.pushes[0]).toMatchObject([{ fields: { description: "first" } }]);
    expect(server.pushes[0]).toHaveLength(1);
    // The server never counts our own first edit against the second.
    expect(server.pushes[1]).toMatchObject([{ base_version: 3, fields: { description: "second" } }]);
    expect(await outbox()).toEqual([]);
  });
});

describe("device id", () => {
  it("is made once per local database and sent with every push, the same after a restart", async () => {
    const { server, engine, storage } = await withTodo();
    await engine.editTodo(TODO_ID, { title: "first" });
    await engine.sync();
    const restarted = new SyncEngine({ storage, transport: server.transport });
    await restarted.editTodo(TODO_ID, { title: "second" });
    await restarted.sync();

    expect(server.devices.length).toBeGreaterThanOrEqual(2);
    expect(server.devices[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(server.devices).size).toBe(1);
    expect(await storage.transaction((tx) => tx.getDeviceId())).toBe(server.devices[0]);
  });

  it("differs between local databases", async () => {
    const a = await withTodo();
    const b = await withTodo();
    for (const { engine } of [a, b]) {
      await engine.editTodo(TODO_ID, { title: "x" });
      await engine.sync();
    }
    expect(a.server.devices.at(-1)).not.toBe(b.server.devices.at(-1));
  });
});

describe("an op whose push got no answer", () => {
  it("stays marked sent across a restart, so a later edit is queued separately, not folded into it", async () => {
    const { server, engine, storage } = await withTodo();
    await engine.editTodo(TODO_ID, { title: "first" });
    server.setOffline(true); // the push fails; the server may or may not have applied it
    await expect(engine.sync()).rejects.toThrow();
    server.setOffline(false);

    const restarted = new SyncEngine({ storage, transport: server.transport });
    await restarted.editTodo(TODO_ID, { title: "second" });
    await restarted.sync();

    expect(server.pushes).toHaveLength(1);
    expect(server.pushes[0]).toMatchObject([
      { base_version: 3, fields: { title: "first" } },
      { base_version: 3, fields: { title: "second" } },
    ]);
    expect(await storage.transaction((tx) => tx.outbox())).toEqual([]);
  });
});

describe("an op the server rejects", () => {
  it("leaves the outbox, the row reverts to the server's copy, and a rejected event fires", async () => {
    const { server, engine, row, outbox } = await withTodo();
    const rejected: unknown[] = [];
    engine.onRejected((e) => rejected.push(e));
    await engine.editTodo(TODO_ID, { description: "poison" });
    await engine.editTodo(TODO_ID, { description: "poison 2" }); // folds into the same op
    server.respondWith(() => ({ status: "rejected", reason: "db_error:22003" }));
    // The row hasn't changed on the server, so only a pull from before its seq brings it back.
    server.serve({ seq: 10, todos: [serverTodo()] });
    await engine.sync();

    expect(await outbox()).toEqual([]);
    expect(server.pulls.at(-1)).toBeLessThan(10);
    expect(await row()).toEqual(serverTodo());
    expect(rejected).toEqual([
      { op: expect.objectContaining({ kind: "update", id: TODO_ID }), reason: "db_error:22003" },
    ]);

    // Later edits sync normally.
    server.respondWith(() => ({}));
    await engine.editTodo(TODO_ID, { description: "fine" });
    await engine.sync();
    expect(await outbox()).toEqual([]);
    expect(server.pulls.at(-1)).toBe(10);
  });

  it("a rejected create removes the local row the server never had", async () => {
    const { server, engine, storage } = setup();
    server.respondWith(() => ({ status: "rejected", reason: "invalid" }));
    const id = await engine.createTodo({ title: "Never", sort_key: "a0" });
    await engine.sync();
    expect((await storage.transaction((tx) => tx.getRow("todos", id)))!.deleted_at).not.toBeNull();
  });
});

describe("a long outbox", () => {
  it("is pushed in order, in chunks the server accepts", async () => {
    const { server, engine, storage } = setup();
    for (let i = 0; i < PUSH_MAX_OPS + 5; i++) await engine.createTodo({ title: `t${i}`, sort_key: "a0" });
    await engine.sync();
    expect(server.pushes.map((p) => p.length)).toEqual([PUSH_MAX_OPS, 5]);
    expect(server.pushes.flat().map((o) => (o.kind === "create" && o.entity === "todo" ? o.fields.title : ""))).toEqual(
      Array.from({ length: PUSH_MAX_OPS + 5 }, (_, i) => `t${i}`),
    );
    expect(await storage.transaction((tx) => tx.outbox())).toEqual([]);
  });
});

describe("categories and series", () => {
  it("deleting a category leaves its todos uncategorized locally", async () => {
    const { storage, engine } = setup();
    const cat = await engine.createCategory({ name: "Work", color: "#112233" });
    const todo = await engine.createTodo({ title: "Report", sort_key: "a0", category_id: cat });
    await engine.editCategory(cat, { name: "Job" });
    expect(await storage.transaction((tx) => tx.getRow("categories", cat))).toMatchObject({ name: "Job" });

    await engine.deleteCategory(cat);
    expect(await storage.transaction((tx) => tx.getRow("todos", todo))).toMatchObject({ category_id: null });
    expect((await storage.transaction((tx) => tx.outbox())).map((o) => [o.entity, o.kind])).toEqual([
      ["category", "create"],
      ["todo", "create"],
      ["category", "delete"],
    ]);
  });

  it("series create, edit and delete show the series at once and queue ops", async () => {
    const { storage, server, engine } = setup();
    const id = await engine.createSeries({ title: "Gym", rule_type: "weekdays", weekdays: [1, 3], start_date: "2026-12-01" });
    expect(await storage.transaction((tx) => tx.getRow("series", id))).toMatchObject({
      title: "Gym",
      overdue_behavior: "stay",
      generated_until: null,
      version: 0,
    });
    await engine.sync();
    await engine.editSeries(id, { title: "Swim" });
    await engine.deleteSeries(id);
    expect(server.pushes[0]).toMatchObject([{ entity: "series", kind: "create" }]);
    expect((await storage.transaction((tx) => tx.outbox())).map((o) => o.kind)).toEqual(["update", "delete"]);
    expect((await storage.transaction((tx) => tx.getRow("series", id)))!.deleted_at).not.toBeNull();
  });
});

describe("change events", () => {
  it("fire after every local write and after a pull that brought rows", async () => {
    const { server, engine } = setup();
    const events: string[] = [];
    engine.onChange((e) => events.push(e.source));
    await engine.createTodo({ title: "a", sort_key: "a0" });
    await engine.sync(); // pull brings nothing
    server.serve({ seq: 10, todos: [serverTodo()] });
    await engine.sync();
    expect(events).toEqual(["local", "pull"]);
  });
});
