import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { Op, type PullResponse, type PushResponse, type Todo } from "@todo/core";
import { buildApp } from "./app.ts";
import { createSession } from "./auth.ts";
import { createUser } from "./users.ts";
import { seriesHook } from "./series.ts";
import { runNightlyIfDue, startNightly } from "./nightly.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

type OpInput = z.input<typeof Op> extends infer O ? (O extends unknown ? Omit<O, "op_id"> & { op_id?: string } : never) : never;

/** Instant at a Santiago wall-clock time in summer (UTC-3). */
/** The test device's id, sent with every push. */
const DEVICE = randomUUID();
const summer =(date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-03:00`);

describe.skipIf(!DATABASE_URL)("nightly job", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let token: string;
  let userId: string;
  let now: Date;
  let notices: { userId: string; seq: number }[];
  const syncHub = { notify: (userId: string, seq: number) => void notices.push({ userId, seq }) };

  beforeEach(async () => {
    await app?.close();
    await pool?.end();
    pool = await freshDb();
    userId = await createUser(pool, "me@example.com", "pw");
    token = await createSession(pool, userId, "test");
    app = await buildApp({ pool, onSeriesOp: seriesHook({ now: () => now }) });
    notices = [];
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  async function push(...ops: OpInput[]): Promise<PushResponse> {
    const payload = { device_id: DEVICE, ops: ops.map((op) => ({ op_id: randomUUID(), ...op })) };
    const res = await app.inject({
      method: "POST",
      url: "/sync/push",
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }
  async function pull(since = 0): Promise<PullResponse> {
    const res = await app.inject({
      method: "GET",
      url: `/sync/pull?since=${since}`,
      headers: { authorization: `Bearer ${token}` },
    });
    return res.json();
  }
  async function todo(id: string): Promise<Todo> {
    return (await pull()).todos.find((t) => t.id === id)!;
  }
  async function createTodo(fields: Record<string, unknown>): Promise<string> {
    const id = randomUUID();
    await push({ entity: "todo", kind: "create", id, fields: { title: "t", ...fields } } as OpInput);
    return id;
  }
  /** Titles of the live todos on `date`, untimed in sort_key order. */
  async function column(date: string): Promise<string[]> {
    return (await pull()).todos
      .filter((t) => t.date === date && t.deleted_at === null && t.start_time === null)
      .sort((a, b) => (a.sort_key < b.sort_key ? -1 : 1))
      .map((t) => t.title);
  }
  const run = (at: Date) => runNightlyIfDue(pool, { now: () => at, syncHub });

  it("moves unfinished move-forward todos from past days to today", async () => {
    const id = await createTodo({ date: "2026-11-30", sort_key: "a0" });
    await run(summer("2026-12-01", "00:05"));
    const row = await todo(id);
    expect(row.date).toBe("2026-12-01");
  });

  it("puts rolled-over todos above today's untimed todos, older date first, then old order", async () => {
    await createTodo({ title: "today-1", date: "2026-12-01", sort_key: "a0" });
    await createTodo({ title: "today-2", date: "2026-12-01", sort_key: "a5" });
    await createTodo({ title: "nov30-b", date: "2026-11-30", sort_key: "a3" });
    await createTodo({ title: "nov30-a", date: "2026-11-30", sort_key: "a1" });
    await createTodo({ title: "nov28", date: "2026-11-28", sort_key: "a9" });

    await run(summer("2026-12-01", "00:05"));

    expect(await column("2026-12-01")).toEqual(["nov28", "nov30-a", "nov30-b", "today-1", "today-2"]);
  });

  it("records rollover as a server change: it wins over a stale date edit, while the stale description edit lands", async () => {
    const id = await createTodo({ date: "2026-11-30", sort_key: "a0" });
    await run(summer("2026-12-01", "00:05"));

    const res = await push({
      entity: "todo",
      kind: "update",
      id,
      base_version: 1,
      fields: { description: "written offline", date: "2026-11-29" },
    });

    expect(res.results[0]).toMatchObject({ status: "applied", dropped_fields: ["date"] });
    expect(await todo(id)).toMatchObject({ date: "2026-12-01", description: "written offline" });
  });

  it("extends every live series window to windowEnd(today)", async () => {
    now = summer("2026-12-01", "12:00"); // window ends Sunday 2027-01-03
    const live = randomUUID();
    const gone = randomUUID();
    for (const id of [live, gone]) {
      await push({ entity: "series", kind: "create", id, fields: { title: "Gym", rule_type: "daily", start_date: "2026-12-01" } });
    }
    await push({ entity: "series", kind: "delete", id: gone, base_version: 2 });

    await run(summer("2026-12-08", "00:05")); // Tuesday: window now ends Sunday 2027-01-10

    const { series, todos } = await pull();
    const lastDate = (sid: string) =>
      todos.filter((t) => t.series_id === sid && t.deleted_at === null).map((t) => t.series_date!).sort().at(-1);
    expect(series.find((s) => s.id === live)!.generated_until).toBe("2027-01-10");
    expect(lastDate(live)).toBe("2027-01-10");
    expect(todos.filter((t) => t.series_id === gone && t.series_date! > "2027-01-03")).toEqual([]);
  });

  it("runs once per night: a second run is not due and changes nothing", async () => {
    await createTodo({ date: "2026-11-30", sort_key: "a0" });
    expect(await run(summer("2026-12-01", "00:05"))).toBe(true);
    const before = await pull();

    expect(await run(summer("2026-12-01", "09:00"))).toBe(false);

    expect(await pull()).toEqual(before);
  });

  it("is not due before 00:05", async () => {
    await run(summer("2026-11-30", "00:05"));
    const id = await createTodo({ date: "2026-11-30", sort_key: "a0" });

    expect(await run(summer("2026-12-01", "00:04"))).toBe(false);
    expect((await todo(id)).date).toBe("2026-11-30");
  });

  it("broadcasts the user's latest seq after running", async () => {
    await createTodo({ date: "2026-11-30", sort_key: "a0" });
    await run(summer("2026-12-01", "00:05"));
    expect(notices).toEqual([{ userId, seq: (await pull()).seq }]);
  });

  it("catches up after a missed night", async () => {
    await run(summer("2026-11-29", "00:05"));
    const a = await createTodo({ title: "a", date: "2026-11-29", sort_key: "a0" });
    const b = await createTodo({ title: "b", date: "2026-11-30", sort_key: "a0" });
    // Server down on the night of Nov 30 -> Dec 1; it comes back at noon.

    expect(await run(summer("2026-12-01", "12:00"))).toBe(true);

    expect((await todo(a)).date).toBe("2026-12-01");
    expect((await todo(b)).date).toBe("2026-12-01");
  });

  it("runs on the spring-forward night, when 00:00 to 00:59 doesn't exist", async () => {
    // Chile jumps from Sat 2026-09-05 23:59:59 (UTC-4) to Sun 2026-09-06 01:00 (UTC-3).
    await run(new Date("2026-09-05T12:00:00-04:00"));
    const id = await createTodo({ date: "2026-09-05", sort_key: "a0" });

    expect(await run(new Date("2026-09-06T01:04:00-03:00"))).toBe(false);
    expect(await run(new Date("2026-09-06T01:05:00-03:00"))).toBe(true);

    expect((await todo(id)).date).toBe("2026-09-06");
  });

  it("scheduler catches up on startup, then runs when the next night comes", async () => {
    await run(summer("2026-11-29", "00:05"));
    const id = await createTodo({ date: "2026-11-29", sort_key: "a0" });
    let clock = summer("2026-12-01", "08:00");
    const stop = startNightly(pool, { now: () => clock, syncHub, intervalMs: 5 });
    try {
      await vi.waitFor(async () => expect((await todo(id)).date).toBe("2026-12-01"));

      clock = summer("2026-12-02", "00:05");
      await vi.waitFor(async () => expect((await todo(id)).date).toBe("2026-12-02"));
    } finally {
      stop();
    }
  });

  it("leaves stay, done, deleted, backlog, today's and future todos alone", async () => {
    const stay = await createTodo({ date: "2026-11-30", sort_key: "a0", overdue_behavior: "stay" });
    const done = await createTodo({ date: "2026-11-30", sort_key: "a1" });
    const gone = await createTodo({ date: "2026-11-30", sort_key: "a2" });
    const backlog = await createTodo({ date: null, sort_key: "a3" });
    const later = await createTodo({ date: "2026-12-02", sort_key: "a4" });
    await push(
      { entity: "todo", kind: "set_done", id: done, base_version: 1, done: true },
      { entity: "todo", kind: "delete", id: gone, base_version: 1 },
    );
    const before = await pull();

    await run(summer("2026-12-01", "00:05"));

    const after = await pull();
    for (const id of [stay, done, gone, backlog, later]) {
      expect(after.todos.find((t) => t.id === id)).toEqual(before.todos.find((t) => t.id === id));
    }
  });
});
