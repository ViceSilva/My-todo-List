import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SyncEngine, type Category, type Op, type PullResponse, type PushResponse, type Todo, type Transport } from "@todo/core";
import { MobileStorage, type Db } from "./storage.ts";

// Runs the phone's storage on node:sqlite (same SQL engine family as expo-sqlite).
function nodeDb(): Db {
  const db = new DatabaseSync(":memory:");
  return {
    exec: async (sql) => void db.exec(sql),
    run: async (sql, params = []) => void db.prepare(sql).run(...params),
    all: async <T>(sql: string, params: (string | number | null)[] = []) => db.prepare(sql).all(...params) as T[],
  };
}

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

const todo = (fields: Partial<Todo> = {}): Todo => ({
  id: uuid(), version: 1, field_versions: {}, seq: 3, deleted_at: null, title: "Buy milk", description: null, start_time: null,
  duration_min: null, category_id: null, overdue_behavior: "move_forward", date: "2026-12-16", sort_key: "a0", done: false,
  series_id: null, series_date: null, overridden_fields: [], deleted_by: null, ...fields,
});
const category = (fields: Partial<Category> = {}): Category => ({ id: uuid(), version: 1, field_versions: {}, seq: 1, deleted_at: null, name: "Work", color: "#112233", ...fields });

describe("MobileStorage", () => {
  it("queries a day, the backlog and categories, hiding deleted rows", async () => {
    const s = await MobileStorage.open(nodeDb());
    const work = category();
    const a = todo({ sort_key: "a1" }), b = todo({ sort_key: "a0", category_id: work.id });
    const gone = todo({ deleted_at: "2026-12-16T00:00:00.000Z" });
    const later = todo({ date: "2026-12-17" }), loose = todo({ date: null });
    await s.transaction(async (tx) => {
      await tx.putRow("categories", work);
      for (const t of [a, b, gone, later, loose]) await tx.putRow("todos", t);
    });
    expect((await s.todosBetween("2026-12-16", "2026-12-16")).map((t) => t.id)).toEqual([b.id, a.id]);
    expect((await s.todosBetween("2026-12-16", "2026-12-16", work.id)).map((t) => t.id)).toEqual([b.id]);
    expect((await s.backlog()).map((t) => t.id)).toEqual([loose.id]);
    expect(await s.categories()).toEqual([work]);
  });

  it("rolls back a failed transaction and keeps the outbox and cursor", async () => {
    const s = await MobileStorage.open(nodeDb());
    const op: Op = { op_id: uuid(), entity: "category", kind: "create", id: uuid(), fields: { name: "A", color: "#000000" } };
    await s.transaction(async (tx) => {
      await tx.appendOp(op);
      await tx.setCursor(7);
    });
    await expect(s.transaction(async (tx) => { await tx.setCursor(9); throw new Error("boom"); })).rejects.toThrow("boom");
    await s.transaction(async (tx) => {
      expect(await tx.getCursor()).toBe(7);
      expect(await tx.outbox()).toEqual([op]);
    });
  });

  it("wipes everything when the account changes", async () => {
    const s = await MobileStorage.open(nodeDb());
    await s.transaction((tx) => tx.putRow("todos", todo()));
    await s.resetForAccount("https://x a@b.c");
    expect(await s.backlog()).toEqual([]);
    expect(await s.account()).toBe("https://x a@b.c");
  });

  it("works under the sync engine: create, toggle done, push, pull", async () => {
    const s = await MobileStorage.open(nodeDb());
    const pushed: Op[] = [];
    const transport: Transport = {
      push: async (ops): Promise<PushResponse> => (pushed.push(...ops), { seq: 5, results: ops.map((o) => ({ op_id: o.op_id, status: "applied" as const })) } as PushResponse),
      pull: async (): Promise<PullResponse> => ({ seq: 5, categories: [], series: [], todos: [] }) as PullResponse,
    };
    const engine = new SyncEngine({ storage: s, transport });
    const id = await engine.createTodo({ title: "Walk", date: "2026-12-16", sort_key: "a0" });
    await engine.toggleDone(id);
    expect((await s.todosBetween("2026-12-16", "2026-12-16"))[0]).toMatchObject({ title: "Walk", done: true });
    await engine.sync();
    expect(pushed.length).toBeGreaterThan(0);
    await s.transaction(async (tx) => {
      expect(await tx.outbox()).toEqual([]);
      expect(await tx.getCursor()).toBe(5);
      expect(await tx.getDeviceId()).toBeTruthy();
    });
  });
});
