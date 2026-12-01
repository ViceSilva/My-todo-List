import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Category, Op, Todo } from "@todo/core";
import { SqliteStorage } from "./sqliteStorage.ts";

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function todo(fields: Partial<Todo> = {}): Todo {
  return {
    id: uuid(),
    version: 1,
    field_versions: { title: { version: 1, by: "server" } },
    seq: 3,
    deleted_at: null,
    title: "Buy milk",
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
    ...fields,
  };
}

function category(fields: Partial<Category> = {}): Category {
  return { id: uuid(), version: 1, field_versions: {}, seq: 1, deleted_at: null, name: "Work", color: "#112233", ...fields };
}

const createOp = (id: string, title: string): Op => ({
  op_id: uuid(),
  entity: "todo",
  kind: "create",
  id,
  fields: { title, date: null, sort_key: "a0", description: null, start_time: null, duration_min: null, category_id: null, overdue_behavior: "move_forward", done: false },
});

const dirs: string[] = [];
function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), "todo-desktop-"));
  dirs.push(dir);
  return join(dir, "todo.db");
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("SqliteStorage", () => {
  it("keeps rows, the outbox and the cursor across a restart", async () => {
    const file = tempFile();
    const row = todo({ done: true, overridden_fields: ["date"], deleted_at: "2026-12-01T10:00:00.000Z", deleted_by: "user" });
    const op = createOp(row.id, "Buy milk");

    const first = new SqliteStorage(file);
    await first.transaction(async (tx) => {
      await tx.putRow("todos", row);
      await tx.appendOp(op);
      await tx.setCursor(42);
    });
    first.close();

    const second = new SqliteStorage(file);
    await second.transaction(async (tx) => {
      expect(await tx.getRow("todos", row.id)).toEqual(row);
      expect(await tx.getRow("todos", uuid())).toBeNull();
      expect(await tx.outbox()).toEqual([op]);
      expect(await tx.getCursor()).toBe(42);
    });
    second.close();
  });

  it("keeps the device id across a restart and clears it only when the local data is wiped", async () => {
    const file = tempFile();
    const id = uuid();
    const first = new SqliteStorage(file);
    expect(await first.transaction((tx) => tx.getDeviceId())).toBeNull();
    await first.transaction((tx) => tx.setDeviceId(id));
    first.close();

    const second = new SqliteStorage(file);
    expect(await second.transaction((tx) => tx.getDeviceId())).toBe(id);
    await second.resetForAccount("https://other.example|me@example.com");
    expect(await second.transaction((tx) => tx.getDeviceId())).toBeNull();
    second.close();
  });

  it("starts with cursor 0 and an empty outbox", async () => {
    const s = new SqliteStorage(":memory:");
    await s.transaction(async (tx) => {
      expect(await tx.getCursor()).toBe(0);
      expect(await tx.outbox()).toEqual([]);
    });
  });

  it("rolls back every write when the transaction throws", async () => {
    const s = new SqliteStorage(":memory:");
    const row = todo();
    await expect(
      s.transaction(async (tx) => {
        await tx.putRow("todos", row);
        await tx.setCursor(9);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await s.transaction(async (tx) => {
      expect(await tx.getRow("todos", row.id)).toBeNull();
      expect(await tx.getCursor()).toBe(0);
    });
  });

  it("putRow replaces a row by id", async () => {
    const s = new SqliteStorage(":memory:");
    const row = todo();
    await s.transaction(async (tx) => {
      await tx.putRow("todos", row);
      await tx.putRow("todos", { ...row, title: "Buy oat milk", version: 2 });
      expect(await tx.getRow("todos", row.id)).toMatchObject({ title: "Buy oat milk", version: 2 });
    });
  });

  it("keeps outbox order; replaceOp keeps the position, removeOps drops by op_id", async () => {
    const s = new SqliteStorage(":memory:");
    const [a, b, c] = [createOp(uuid(), "a"), createOp(uuid(), "b"), createOp(uuid(), "c")];
    await s.transaction(async (tx) => {
      await tx.appendOp(a);
      await tx.appendOp(b);
      await tx.appendOp(c);
      const a2 = { ...a, fields: { ...(a as Extract<Op, { kind: "create"; entity: "todo" }>).fields, title: "a2" } } as Op;
      await tx.replaceOp(a2);
      await tx.removeOps([b.op_id]);
      expect(await tx.outbox()).toEqual([a2, c]);
    });
  });

  it("keeps the sent mark of outbox ops across a restart, and through replaceOp", async () => {
    const file = tempFile();
    const [a, b] = [createOp(uuid(), "a"), createOp(uuid(), "b")];
    const first = new SqliteStorage(file);
    await first.transaction(async (tx) => {
      await tx.appendOp(a);
      await tx.appendOp(b);
      await tx.markSent([a.op_id]);
      await tx.replaceOp(a);
    });
    first.close();

    const second = new SqliteStorage(file);
    await second.transaction(async (tx) => {
      expect(await tx.sentOps()).toEqual([a.op_id]);
      await tx.removeOps([a.op_id]);
      expect(await tx.sentOps()).toEqual([]);
    });
    second.close();
  });

  it("upgrades a version 1 database, counting its queued ops as sent", async () => {
    const file = tempFile();
    const op = createOp(uuid(), "queued by the old app");
    const Database = (await import("better-sqlite3")).default;
    const old = new Database(file);
    old.exec(`
      CREATE TABLE todos (id TEXT PRIMARY KEY, data TEXT NOT NULL, date TEXT GENERATED ALWAYS AS (json_extract(data, '$.date')) VIRTUAL, sort_key TEXT GENERATED ALWAYS AS (json_extract(data, '$.sort_key')) VIRTUAL, category_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.category_id')) VIRTUAL, live INTEGER GENERATED ALWAYS AS (json_extract(data, '$.deleted_at') IS NULL) VIRTUAL);
      CREATE TABLE series (id TEXT PRIMARY KEY, data TEXT NOT NULL, category_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.category_id')) VIRTUAL, live INTEGER GENERATED ALWAYS AS (json_extract(data, '$.deleted_at') IS NULL) VIRTUAL);
      CREATE TABLE categories (id TEXT PRIMARY KEY, data TEXT NOT NULL, name TEXT GENERATED ALWAYS AS (json_extract(data, '$.name')) VIRTUAL, live INTEGER GENERATED ALWAYS AS (json_extract(data, '$.deleted_at') IS NULL) VIRTUAL);
      CREATE TABLE outbox (pos INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE, op TEXT NOT NULL);
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = 1;
    `);
    old.prepare("INSERT INTO outbox (op_id, op) VALUES (?, ?)").run(op.op_id, JSON.stringify(op));
    old.close();

    const s = new SqliteStorage(file);
    await s.transaction(async (tx) => {
      expect(await tx.outbox()).toEqual([op]);
      // The old app kept "sent" only in memory: it may have pushed this op already.
      expect(await tx.sentOps()).toEqual([op.op_id]);
      const next = createOp(uuid(), "new");
      await tx.appendOp(next);
      expect(await tx.sentOps()).toEqual([op.op_id]);
    });
    s.close();
  });

  it("rowsInCategory returns only live rows of that category", async () => {
    const s = new SqliteStorage(":memory:");
    const cat = uuid();
    const live = todo({ category_id: cat });
    const dead = todo({ category_id: cat, deleted_at: "2026-12-01T10:00:00.000Z", deleted_by: "user" });
    const other = todo({ category_id: uuid() });
    await s.transaction(async (tx) => {
      for (const r of [live, dead, other]) await tx.putRow("todos", r);
      expect(await tx.rowsInCategory("todos", cat)).toEqual([live]);
      expect(await tx.rowsInCategory("series", cat)).toEqual([]);
    });
  });

  it("runs transactions one at a time", async () => {
    const s = new SqliteStorage(":memory:");
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = s.transaction(async (tx) => {
      order.push("first:start");
      await gate;
      await tx.setCursor(1);
      order.push("first:end");
    });
    const second = s.transaction(async (tx) => {
      order.push(`second sees cursor ${await tx.getCursor()}`);
    });
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second sees cursor 1"]);
  });
});

describe("SqliteStorage queries for the UI", () => {
  it("todosBetween returns live todos in the date range ordered by date then sort_key, optionally by category", async () => {
    const s = new SqliteStorage(":memory:");
    const cat = uuid();
    const mon2 = todo({ date: "2026-11-30", sort_key: "a2", category_id: cat });
    const mon1 = todo({ date: "2026-11-30", sort_key: "a1" });
    const tue = todo({ date: "2026-12-01", sort_key: "a0", category_id: cat });
    const before = todo({ date: "2026-11-29" });
    const after = todo({ date: "2026-12-07" });
    const deleted = todo({ date: "2026-12-01", deleted_at: "2026-12-01T10:00:00.000Z", deleted_by: "user" });
    const backlog = todo({ date: null });
    await s.transaction(async (tx) => {
      for (const r of [mon2, mon1, tue, before, after, deleted, backlog]) await tx.putRow("todos", r);
    });

    expect(await s.todosBetween("2026-11-30", "2026-12-06")).toEqual([mon1, mon2, tue]);
    expect(await s.todosBetween("2026-11-30", "2026-12-06", cat)).toEqual([mon2, tue]);
  });

  it("backlog returns live undated todos by sort_key, optionally by category", async () => {
    const s = new SqliteStorage(":memory:");
    const cat = uuid();
    const b2 = todo({ date: null, sort_key: "a2" });
    const b1 = todo({ date: null, sort_key: "a1", category_id: cat });
    const dated = todo({ date: "2026-12-01" });
    await s.transaction(async (tx) => {
      for (const r of [b2, b1, dated]) await tx.putRow("todos", r);
    });
    expect(await s.backlog()).toEqual([b1, b2]);
    expect(await s.backlog(cat)).toEqual([b1]);
  });

  it("categories returns live categories by name", async () => {
    const s = new SqliteStorage(":memory:");
    const work = category({ name: "Work" });
    const home = category({ name: "Home" });
    const gone = category({ name: "Gone", deleted_at: "2026-12-01T10:00:00.000Z" });
    await s.transaction(async (tx) => {
      for (const r of [work, home, gone]) await tx.putRow("categories", r);
    });
    expect(await s.categories()).toEqual([home, work]);
  });
});
