import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { Op, type PullResponse, type PushResponse, type Series, type Todo } from "@todo/core";
import { buildApp } from "./app.ts";
import { createSession } from "./auth.ts";
import { createUser } from "./users.ts";
import { seriesHook } from "./series.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

type OpInput = z.input<typeof Op> extends infer O ? (O extends unknown ? Omit<O, "op_id"> & { op_id?: string } : never) : never;

// Fake clock: Tuesday 2026-12-01, midday in Santiago. Window ends Sunday 2027-01-03.
const TODAY = "2026-12-01";
const WINDOW_END = "2027-01-03";

describe.skipIf(!DATABASE_URL)("series changes on the server", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let token: string;
  let now: Date;
  /** This device's id, sent with every push. */
  const device = randomUUID();

  beforeAll(async () => {
    pool = await freshDb();
    const userId = await createUser(pool, "me@example.com", "pw");
    token = await createSession(pool, userId, "test");
    app = await buildApp({ pool, onSeriesOp: seriesHook({ now: () => now }) });
  });
  beforeEach(() => {
    now = new Date(`${TODAY}T15:00:00Z`);
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  async function push(...ops: OpInput[]): Promise<PushResponse> {
    const payload = { device_id: device, ops: ops.map((op) => ({ op_id: randomUUID(), ...op })) };
    const res = await app.inject({
      method: "POST",
      url: "/sync/push",
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    expect(res.statusCode, res.body).toBe(200);
    const body: PushResponse = res.json();
    for (const r of body.results) expect(r.status, JSON.stringify(r)).toBe("applied");
    return body;
  }
  async function pull(since = 0): Promise<PullResponse> {
    const res = await app.inject({
      method: "GET",
      url: `/sync/pull?since=${since}`,
      headers: { authorization: `Bearer ${token}` },
    });
    return res.json();
  }
  async function series(id: string): Promise<Series> {
    return (await pull()).series.find((s) => s.id === id)!;
  }
  /** Every instance row of the series (tombstones included), by scheduled date. */
  async function instances(seriesId: string): Promise<Todo[]> {
    return (await pull()).todos
      .filter((t) => t.series_id === seriesId)
      .sort((a, b) => a.series_date!.localeCompare(b.series_date!));
  }
  const live = (todos: Todo[]) => todos.filter((t) => t.deleted_at === null);
  const dates = (todos: Todo[]) => todos.map((t) => t.series_date);

  async function createSeries(fields: Record<string, unknown>): Promise<string> {
    const id = randomUUID();
    await push({
      entity: "series",
      kind: "create",
      id,
      fields: { title: "Gym", rule_type: "daily", start_date: "2026-11-01", ...fields },
    } as OpInput);
    return id;
  }
  async function updateSeries(id: string, fields: Record<string, unknown>) {
    const { version } = await series(id);
    return push({ entity: "series", kind: "update", id, base_version: version, fields } as OpInput);
  }
  async function updateTodo(todo: Todo, fields: Record<string, unknown>) {
    return push({ entity: "todo", kind: "update", id: todo.id, base_version: todo.version, fields } as OpInput);
  }

  describe("create", () => {
    it("fills the window from today with instances carrying the series fields", async () => {
      const id = await createSeries({
        title: "Gym",
        rule_type: "weekdays",
        weekdays: [1, 3, 5],
        start_time: "07:00",
        duration_min: 60,
        description: "legs",
      });
      const rows = await instances(id);
      expect(rows[0]!.series_date).toBe("2026-12-02");
      expect(rows.at(-1)!.series_date).toBe("2027-01-01");
      expect(rows).toHaveLength(14);
      for (const t of rows) {
        expect(t).toMatchObject({
          title: "Gym",
          description: "legs",
          start_time: "07:00",
          duration_min: 60,
          overdue_behavior: "stay",
          date: t.series_date,
          done: false,
          overridden_fields: [],
          deleted_at: null,
        });
      }
      expect((await series(id)).generated_until).toBe(WINDOW_END);
    });

    it("includes today when it matches, and never generates before the start date", async () => {
      const daily = await createSeries({ rule_type: "daily" });
      expect((await instances(daily))[0]!.series_date).toBe(TODAY);
      const later = await createSeries({ rule_type: "daily", start_date: "2026-12-20" });
      const rows = await instances(later);
      expect(rows[0]!.series_date).toBe("2026-12-20");
      expect(rows).toHaveLength(15);
    });

    it("places new instances after the todos already on that day", async () => {
      const todoId = randomUUID();
      await push({
        entity: "todo",
        kind: "create",
        id: todoId,
        fields: { title: "Existing", date: "2026-12-25", sort_key: "a5" },
      });
      const id = await createSeries({ rule_type: "daily" });
      const inst = (await instances(id)).find((t) => t.series_date === "2026-12-25")!;
      expect(inst.sort_key > "a5").toBe(true);
    });
  });

  describe("rename", () => {
    it("renames every live instance, past and future, done ones included, bumping each row", async () => {
      const id = await createSeries({ rule_type: "daily" });
      const first = (await instances(id))[0]!;
      await push({ entity: "todo", kind: "set_done", id: first.id, base_version: first.version, done: true });
      now = new Date("2026-12-05T15:00:00Z");
      const since = (await pull()).seq;
      await updateSeries(id, { title: "Run" });

      const rows = live(await instances(id));
      expect(rows.every((t) => t.title === "Run")).toBe(true);
      const renamedFirst = rows.find((t) => t.id === first.id)!;
      expect(renamedFirst).toMatchObject({ done: true, version: first.version + 2 });
      expect(renamedFirst.field_versions.title).toEqual({ version: renamedFirst.version, by: device });
      expect((await pull(since)).todos).toHaveLength(rows.length);
    });
  });

  describe("field change", () => {
    it("copies the field to instances from tomorrow on that don't override it", async () => {
      const id = await createSeries({ rule_type: "daily", start_time: "07:00" });
      const rows = await instances(id);
      const byDate = (d: string) => rows.find((t) => t.series_date === d)!;
      await updateTodo(byDate("2026-12-03"), { start_time: "09:00" }); // overrides time
      await updateTodo(byDate("2026-12-04"), { date: "2026-12-06" }); // moved, time untouched

      await updateSeries(id, { start_time: "18:00", duration_min: 30 });
      const after = await instances(id);
      const at = (d: string) => after.find((t) => t.series_date === d)!;
      expect(at(TODAY)).toMatchObject({ start_time: "07:00", duration_min: null }); // today is left alone
      expect(at("2026-12-02")).toMatchObject({ start_time: "18:00", duration_min: 30 });
      expect(at("2026-12-03")).toMatchObject({ start_time: "09:00", duration_min: 30 });
      expect(at("2026-12-04")).toMatchObject({ date: "2026-12-06", start_time: "18:00", duration_min: 30 });
      expect(at(WINDOW_END)).toMatchObject({ start_time: "18:00" });
      // Made on behalf of this device's op, so it counts as this device's change.
      expect(at("2026-12-02").field_versions.start_time).toEqual({ version: at("2026-12-02").version, by: device });
    });

    it("keeps an instance edit made offline after editing the series, though its base predates the propagation", async () => {
      const id = await createSeries({ rule_type: "daily", start_time: "07:00" });
      const target = (await instances(id)).find((t) => t.series_date === "2026-12-05")!;
      const { version } = await series(id);
      // Offline: change the series time, then this one instance's time; both pushed in order.
      await push(
        { entity: "series", kind: "update", id, base_version: version, fields: { start_time: "18:00" } },
        { entity: "todo", kind: "update", id: target.id, base_version: target.version, fields: { start_time: "09:30" } },
      );
      const after = await instances(id);
      expect(after.find((t) => t.series_date === "2026-12-05")).toMatchObject({
        start_time: "09:30",
        overridden_fields: ["start_time"],
      });
      expect(after.find((t) => t.series_date === "2026-12-06")).toMatchObject({ start_time: "18:00" });
    });
  });

  describe("rule change", () => {
    it("keeps matching instances, drops untouched non-matching ones, keeps touched ones, and fills gaps", async () => {
      // Mon/Wed/Fri -> Mon/Tue
      const id = await createSeries({ rule_type: "weekdays", weekdays: [1, 3, 5] });
      const rows = await instances(id);
      const byDate = (d: string) => rows.find((t) => t.series_date === d)!;
      await updateTodo(byDate("2026-12-04"), { description: "touched" }); // Fri, overridden

      await updateSeries(id, { weekdays: [1, 2] });
      const after = await instances(id);
      const at = (d: string) => after.find((t) => t.series_date === d);

      expect(at("2026-12-07")).toMatchObject({ id: byDate("2026-12-07").id, deleted_at: null }); // Mon kept
      expect(at("2026-12-02")).toMatchObject({ deleted_by: "system" }); // Wed dropped
      expect(at("2026-12-02")!.deleted_at).not.toBeNull();
      expect(at("2026-12-04")).toMatchObject({ deleted_at: null, description: "touched", series_id: id }); // touched
      expect(at("2026-12-08")).toMatchObject({ deleted_at: null, title: "Gym" }); // Tue generated
      expect(at(TODAY)).toBeUndefined(); // only from tomorrow on
      expect(dates(live(after))).toEqual([
        "2026-12-04",
        "2026-12-07",
        "2026-12-08",
        "2026-12-14",
        "2026-12-15",
        "2026-12-21",
        "2026-12-22",
        "2026-12-28",
        "2026-12-29",
      ]);
    });

    it("keeps non-matching instances the user marked done or reordered, still taking series field changes", async () => {
      // Mon/Wed/Fri -> Mon only
      const id = await createSeries({ rule_type: "weekdays", weekdays: [1, 3, 5] });
      const rows = await instances(id);
      const byDate = (d: string) => rows.find((t) => t.series_date === d)!;
      const doneOne = byDate("2026-12-02"); // Wed
      const movedOne = byDate("2026-12-04"); // Fri
      await push({ entity: "todo", kind: "set_done", id: doneOne.id, base_version: doneOne.version, done: true });
      await updateTodo(movedOne, { sort_key: "a0" }); // reordered within its day

      await updateSeries(id, { weekdays: [1] });
      await updateSeries(id, { description: "new notes" });
      const after = await instances(id);
      const at = (d: string) => after.find((t) => t.series_date === d)!;
      expect(at("2026-12-02")).toMatchObject({ id: doneOne.id, deleted_at: null, done: true, description: "new notes" });
      expect(at("2026-12-04")).toMatchObject({ id: movedOne.id, deleted_at: null, sort_key: "a0", description: "new notes" });
      expect(at("2026-12-09").deleted_by).toBe("system"); // untouched Wed still dropped
    });

    it("revives a system tombstone when the rule produces its date again, but never a user one", async () => {
      const id = await createSeries({ rule_type: "weekdays", weekdays: [3] });
      const rows = await instances(id);
      const userDeleted = rows.find((t) => t.series_date === "2026-12-09")!;
      await push({ entity: "todo", kind: "delete", id: userDeleted.id, base_version: userDeleted.version });

      await updateSeries(id, { weekdays: [4] }); // Wed -> Thu: Wednesdays become system tombstones
      await updateSeries(id, { weekdays: [3] }); // back to Wed
      const after = await instances(id);
      const at = (d: string) => after.find((t) => t.series_date === d)!;
      expect(at("2026-12-02")).toMatchObject({ id: rows[0]!.id, deleted_at: null, deleted_by: null });
      expect(at("2026-12-09")).toMatchObject({ deleted_by: "user" });
      expect(at("2026-12-09").deleted_at).not.toBeNull();
      expect(dates(live(after))).toEqual(["2026-12-02", "2026-12-16", "2026-12-23", "2026-12-30"]);
    });

    it("treats a later start date as a rule change", async () => {
      const id = await createSeries({ rule_type: "daily" });
      await updateSeries(id, { start_date: "2026-12-30" });
      expect(dates(live(await instances(id)))).toEqual([TODAY, "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", WINDOW_END]);
    });
  });

  describe("delete", () => {
    it("a deleted instance is never regenerated", async () => {
      const id = await createSeries({ rule_type: "daily" });
      const victim = (await instances(id)).find((t) => t.series_date === "2026-12-10")!;
      await push({ entity: "todo", kind: "delete", id: victim.id, base_version: victim.version });
      await updateSeries(id, { rule_type: "workdays" });
      await updateSeries(id, { rule_type: "daily" });
      const row = (await instances(id)).find((t) => t.series_date === "2026-12-10")!;
      expect(row).toMatchObject({ id: victim.id, deleted_by: "user" });
    });

    it("tombstones unfinished instances dated today or later or in the backlog; keeps done and past ones", async () => {
      const id = await createSeries({ rule_type: "daily" });
      const rows = await instances(id);
      const byDate = (d: string) => rows.find((t) => t.series_date === d)!;
      const done = byDate("2026-12-03");
      await push({ entity: "todo", kind: "set_done", id: done.id, base_version: done.version, done: true });
      await updateTodo(byDate("2026-12-04"), { date: null }); // backlog
      now = new Date("2026-12-02T15:00:00Z");
      const { version } = await series(id);
      await push({ entity: "series", kind: "delete", id, base_version: version });

      const after = await instances(id);
      const at = (d: string) => after.find((t) => t.series_date === d)!;
      expect(at(TODAY).deleted_at).toBeNull(); // yesterday by now
      expect(at("2026-12-03")).toMatchObject({ deleted_at: null, done: true });
      expect(at("2026-12-02").deleted_at).not.toBeNull();
      expect(at("2026-12-04").deleted_at).not.toBeNull();
      expect(dates(live(after))).toEqual([TODAY, "2026-12-03"]);
    });
  });
});
