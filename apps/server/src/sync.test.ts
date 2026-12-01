import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { PullResponse, Op, type PushResponse, type Todo } from "@todo/core";
import { buildApp } from "./app.ts";
import type { SeriesHook, SeriesOpEvent } from "./sync.ts";
import { createSession } from "./auth.ts";
import { createUser } from "./users.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

// Distributes over the op union; uses input types so create defaults stay optional.
type OpInput = z.input<typeof Op> extends infer O ? (O extends unknown ? Omit<O, "op_id"> & { op_id?: string } : never) : never;

describe.skipIf(!DATABASE_URL)("sync push and pull", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let token: string;
  /** Another device of the same user. */
  let otherToken: string;

  beforeAll(async () => {
    pool = await freshDb();
    const userId = await createUser(pool, "me@example.com", "pw");
    token = await createSession(pool, userId, "test");
    otherToken = await createSession(pool, userId, "other");
    app = await buildApp({ pool });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  const auth = (t = token) => ({ authorization: `Bearer ${t}` });

  /** Device ids (the writer): this device and the user's other device. */
  const device = randomUUID();
  const otherDevice = randomUUID();

  async function pushFrom(t: string, deviceId: string, ...ops: OpInput[]): Promise<PushResponse> {
    const payload = { device_id: deviceId, ops: ops.map((op) => ({ op_id: randomUUID(), ...op })) };
    const res = await app.inject({ method: "POST", url: "/sync/push", headers: auth(t), payload });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }
  const push = (...ops: OpInput[]) => pushFrom(token, device, ...ops);
  /** Pushes from the user's other device. */
  const pushOther = (...ops: OpInput[]) => pushFrom(otherToken, otherDevice, ...ops);

  async function pull(since: number): Promise<PullResponse> {
    const res = await app.inject({ method: "GET", url: `/sync/pull?since=${since}`, headers: auth() });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }

  async function cursor(): Promise<number> {
    return (await pull(0)).seq;
  }

  async function todo(id: string): Promise<Todo> {
    const row = (await pull(0)).todos.find((t) => t.id === id);
    expect(row).toBeDefined();
    return row!;
  }

  const newTodo = (fields: Record<string, unknown> = {}) => {
    const id = randomUUID();
    return {
      id,
      op: {
        entity: "todo",
        kind: "create",
        id,
        fields: { title: "Write report", date: "2026-11-30", sort_key: "a0", ...fields },
      } as OpInput,
    };
  };

  it("requires a session", async () => {
    const res = await app.inject({ method: "GET", url: "/sync/pull?since=0" });
    expect(res.statusCode).toBe(401);
  });

  it("creates a todo and pulls it back as a synced row", async () => {
    const since = await cursor();
    const { id, op } = newTodo({ description: "Q4" });
    const res = await push(op);
    expect(res.results[0]!.status).toBe("applied");
    expect(res.seq).toBeGreaterThan(since);

    const pulled = await pull(since);
    expect(pulled.seq).toBe(res.seq);
    expect(pulled.todos).toEqual([
      expect.objectContaining({
        id,
        title: "Write report",
        description: "Q4",
        date: "2026-11-30",
        done: false,
        overdue_behavior: "move_forward",
        version: 1,
        deleted_at: null,
        series_id: null,
      }),
    ]);
    expect(pulled.todos[0]).not.toHaveProperty("user_id");
  });

  it("applies a retried op only once and answers the retry with the first answer", async () => {
    const { id, op } = newTodo();
    const op_id = randomUUID();
    const created = await push({ ...op, op_id });
    const rename: OpInput = { op_id: randomUUID(), entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Retry me" } };
    const first = await push(rename);
    const second = await push(rename);
    expect(first.results[0]).toMatchObject({ status: "applied", versions: { from: 1, to: 2 } });
    expect(second.results[0]).toEqual(first.results[0]);
    expect((await todo(id)).version).toBe(2);
    expect((await push({ ...op, op_id })).results[0]).toEqual(created.results[0]);
  });

  it("keeps the existing row when a create reuses its id", async () => {
    const { id, op } = newTodo();
    await push(op);
    const again = await push({ ...op, fields: { ...(op as { fields: object }).fields, title: "Other" } } as OpInput);
    expect(again.results[0]!.status).toBe("dropped");
    expect((await todo(id)).title).toBe("Write report");
  });

  it("applies an update based on the current version and bumps version, seq and field versions", async () => {
    const { id, op } = newTodo();
    expect((await push(op)).results[0]!.versions).toEqual({ from: 0, to: 1 });
    const before = await todo(id);
    const res = await push({ entity: "todo", kind: "update", id, base_version: 1, fields: { description: "new", date: null } });
    // The version range the op produced, so the client can tell its own changes apart.
    expect(res.results[0]!.versions).toEqual({ from: 1, to: 2 });
    const after = await todo(id);
    expect(after).toMatchObject({ description: "new", date: null, version: 2 });
    expect(after.seq).toBeGreaterThan(before.seq);
    // Each changed field records the version and the device that changed it.
    const mine = { version: 2, by: device };
    expect(after.field_versions).toMatchObject({ description: mine, date: mine });
  });

  it("refuses a push without a valid device id", async () => {
    const ops = [newTodo().op].map((op) => ({ op_id: randomUUID(), ...op }));
    for (const payload of [{ ops }, { device_id: "laptop", ops }]) {
      const res = await app.inject({ method: "POST", url: "/sync/push", headers: auth(), payload });
      expect(res.statusCode).toBe(400);
    }
  });

  it("counts the device's own change as its own after it signs in again with a new session", async () => {
    const { id, op } = newTodo();
    await push(op);
    // Applied under the first session; the device never saw the answer.
    await push({ entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Before re-login" } });
    // Signed in again (new session, same device): its queued edit of the same field still lands.
    const userId = (await pool.query<{ id: string }>("SELECT id FROM users")).rows[0]!.id;
    const newToken = await createSession(pool, userId, "test");
    const res = await pushFrom(newToken, device, {
      entity: "todo",
      kind: "update",
      id,
      base_version: 1,
      fields: { title: "After re-login" },
    });
    expect(res.results[0]!.status).toBe("applied");
    expect((await todo(id)).title).toBe("After re-login");
  });

  it("resolves a stale update field by field: only fields changed since the base version lose", async () => {
    const { id, op } = newTodo();
    await push(op);
    // Another device moves the todo: version 2 changes only `date`.
    await pushOther({ entity: "todo", kind: "update", id, base_version: 1, fields: { date: "2026-12-01" } });
    // This device, still on version 1, edited the date and the description offline.
    const res = await push({
      entity: "todo",
      kind: "update",
      id,
      base_version: 1,
      fields: { date: "2026-12-05", description: "written at 11 pm" },
    });
    expect(res.results[0]).toMatchObject({ status: "applied", dropped_fields: ["date"] });
    expect(await todo(id)).toMatchObject({ date: "2026-12-01", description: "written at 11 pm", version: 3 });
  });

  it("drops a stale update whose every field lost, without bumping the version", async () => {
    const { id, op } = newTodo();
    await push(op);
    await pushOther({ entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Server" } });
    const res = await push({ entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Stale" } });
    expect(res.results[0]).toMatchObject({ status: "dropped", dropped_fields: ["title"] });
    expect(await todo(id)).toMatchObject({ title: "Server", version: 2 });
  });

  it("never lets a device's own earlier change make its stale edit lose", async () => {
    const { id, op } = newTodo();
    await push(op);
    // All made on this device before it pulled version 2 (e.g. queued while a push was in flight).
    await push({ entity: "todo", kind: "update", id, base_version: 1, fields: { title: "First" } });
    await push({ entity: "todo", kind: "set_done", id, base_version: 1, done: true });
    const res = await push(
      { entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Second" } },
      { entity: "todo", kind: "set_done", id, base_version: 1, done: false },
    );
    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect(await todo(id)).toMatchObject({ title: "Second", done: false, version: 5 });
  });

  it("still lets another device's newer change win after this device also changed the field", async () => {
    const { id, op } = newTodo();
    await push(op);
    await push({ entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Mine" } });
    await pushOther({ entity: "todo", kind: "update", id, base_version: 2, fields: { title: "Theirs" } });
    const res = await push({ entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Mine again" } });
    expect(res.results[0]).toMatchObject({ status: "dropped", dropped_fields: ["title"] });
    expect((await todo(id)).title).toBe("Theirs");
  });

  describe("delete", () => {
    it("always wins, even when stale and over completion", async () => {
      const { id, op } = newTodo();
      await push(op);
      await push({ entity: "todo", kind: "set_done", id, base_version: 1, done: true });
      const res = await push({ entity: "todo", kind: "delete", id, base_version: 1 });
      expect(res.results[0]!.status).toBe("applied");
      const row = await todo(id);
      expect(row.deleted_at).not.toBeNull();
      expect(row).toMatchObject({ deleted_by: "user", version: 3 });
    });

    it("drops later ops on a deleted row", async () => {
      const { id, op } = newTodo();
      await push(op);
      await push({ entity: "todo", kind: "delete", id, base_version: 1 });
      const res = await push(
        { entity: "todo", kind: "update", id, base_version: 2, fields: { title: "Too late" } },
        { entity: "todo", kind: "set_done", id, base_version: 2, done: true },
        { entity: "todo", kind: "delete", id, base_version: 2 },
      );
      expect(res.results.map((r) => r.status)).toEqual(["dropped", "dropped", "dropped"]);
      expect(await todo(id)).toMatchObject({ title: "Write report", done: false, version: 2 });
    });
  });

  describe("set_done", () => {
    it("applies when no other done change happened since the base version", async () => {
      const { id, op } = newTodo();
      await push(op);
      await push({ entity: "todo", kind: "update", id, base_version: 1, fields: { title: "Renamed" } });
      await push({ entity: "todo", kind: "set_done", id, base_version: 1, done: true });
      expect(await todo(id)).toMatchObject({ done: true, version: 3, field_versions: { done: { version: 3 } } });
      await push({ entity: "todo", kind: "set_done", id, base_version: 3, done: false });
      expect((await todo(id)).done).toBe(false);
    });

    it("lets done win when both sides changed the done state", async () => {
      const { id, op } = newTodo();
      await push(op);
      await pushOther({ entity: "todo", kind: "set_done", id, base_version: 1, done: true });
      // Stale device unchecks: the other device's check wins.
      await push({ entity: "todo", kind: "set_done", id, base_version: 1, done: false });
      expect((await todo(id)).done).toBe(true);

      // The other device unchecked it since; the stale device's check wins.
      await pushOther({ entity: "todo", kind: "set_done", id, base_version: 2, done: false });
      await push({ entity: "todo", kind: "set_done", id, base_version: 2, done: true });
      expect((await todo(id)).done).toBe(true);
    });
  });

  describe("categories", () => {
    const newCategory = async () => {
      const id = randomUUID();
      await push({ entity: "category", kind: "create", id, fields: { name: "Work", color: "#3366ff" } });
      return id;
    };
    const newSeries = (fields: Record<string, unknown> = {}) => {
      const id = randomUUID();
      return {
        id,
        op: {
          entity: "series",
          kind: "create",
          id,
          fields: { title: "Gym", rule_type: "workdays", start_date: "2026-11-30", ...fields },
        } as OpInput,
      };
    };

    it("deleting a category leaves its todos and series uncategorized, and they sync", async () => {
      const categoryId = await newCategory();
      const t = newTodo({ category_id: categoryId });
      const s = newSeries({ category_id: categoryId });
      await push(t.op, s.op);
      const since = await cursor();

      await push({ entity: "category", kind: "delete", id: categoryId, base_version: 1 });

      const pulled = await pull(since);
      expect(pulled.categories).toEqual([expect.objectContaining({ id: categoryId, deleted_at: expect.any(String) })]);
      expect(pulled.todos).toEqual([expect.objectContaining({ id: t.id, category_id: null, version: 2 })]);
      expect(pulled.series).toEqual([expect.objectContaining({ id: s.id, category_id: null, version: 2 })]);
    });

    it("an assignment to a deleted or unknown category becomes uncategorized", async () => {
      const categoryId = await newCategory();
      await push({ entity: "category", kind: "delete", id: categoryId, base_version: 1 });

      const created = newTodo({ category_id: categoryId });
      const s = newSeries({ category_id: randomUUID() });
      const updated = newTodo();
      await push(created.op, s.op, updated.op, {
        entity: "todo",
        kind: "update",
        id: updated.id,
        base_version: 1,
        fields: { category_id: categoryId, description: "kept" },
      });

      expect((await todo(created.id)).category_id).toBeNull();
      expect(await todo(updated.id)).toMatchObject({ category_id: null, description: "kept" });
      expect((await pull(0)).series.find((x) => x.id === s.id)?.category_id).toBeNull();
    });

    it("follows the same field-by-field rules", async () => {
      const id = await newCategory();
      await pushOther({ entity: "category", kind: "update", id, base_version: 1, fields: { color: "#000000" } });
      await push({ entity: "category", kind: "update", id, base_version: 1, fields: { color: "#ffffff", name: "Job" } });
      expect((await pull(0)).categories.find((c) => c.id === id)).toMatchObject({ name: "Job", color: "#000000" });
    });
  });

  it("pulls rows in the shapes the core schemas define", async () => {
    PullResponse.parse(await pull(0));
  });
});

describe.skipIf(!DATABASE_URL)("sync of series and instances", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let token: string;
  let otherToken: string;
  const seen: SeriesOpEvent[] = [];

  beforeAll(async () => {
    pool = await freshDb();
    const userId = await createUser(pool, "me@example.com", "pw");
    token = await createSession(pool, userId, "test");
    otherToken = await createSession(pool, userId, "other");
    // Stands in for ticket 05: a series create generates one instance on its start date.
    const onSeriesOp: SeriesHook = async (event) => {
      seen.push(event);
      if (event.op.kind !== "create") return;
      const s = event.series;
      await event.client.query(
        `INSERT INTO todos (id, user_id, seq, title, date, sort_key, overdue_behavior, series_id, series_date)
         VALUES (gen_random_uuid(), $1, nextval('sync_seq'), $2, $3, 'a0', $4, $5, $3)`,
        [event.userId, s.title, s.start_date, s.overdue_behavior, s.id],
      );
    };
    app = await buildApp({ pool, onSeriesOp });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  const device = randomUUID();
  async function pushFrom(t: string, deviceId: string, ...ops: OpInput[]): Promise<PushResponse> {
    const payload = { device_id: deviceId, ops: ops.map((op) => ({ op_id: randomUUID(), ...op })) };
    const res = await app.inject({
      method: "POST",
      url: "/sync/push",
      headers: { authorization: `Bearer ${t}` },
      payload,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }
  const push = (...ops: OpInput[]) => pushFrom(token, device, ...ops);
  const pushOther = (...ops: OpInput[]) => pushFrom(otherToken, randomUUID(), ...ops);
  async function pull(): Promise<PullResponse> {
    const res = await app.inject({ method: "GET", url: "/sync/pull?since=0", headers: { authorization: `Bearer ${token}` } });
    return res.json();
  }

  async function newSeriesWithInstance() {
    const seriesId = randomUUID();
    await push({
      entity: "series",
      kind: "create",
      id: seriesId,
      fields: { title: "Gym", rule_type: "daily", start_date: "2026-12-02" },
    });
    const instance = (await pull()).todos.find((t) => t.series_id === seriesId)!;
    expect(instance).toMatchObject({ title: "Gym", series_date: "2026-12-02", overridden_fields: [] });
    return { seriesId, instance };
  }

  it("rejects an update that renames a series instance, applying none of it", async () => {
    const { instance } = await newSeriesWithInstance();
    const res = await push({
      entity: "todo",
      kind: "update",
      id: instance.id,
      base_version: instance.version,
      fields: { title: "Renamed", description: "x" },
    });
    expect(res.results[0]).toMatchObject({ status: "rejected", reason: "instance_title" });
    expect((await pull()).todos.find((t) => t.id === instance.id)).toMatchObject({ title: "Gym", description: null, version: 1 });
  });

  it("records instance field edits in overridden_fields", async () => {
    const { instance } = await newSeriesWithInstance();
    await push({
      entity: "todo",
      kind: "update",
      id: instance.id,
      base_version: 1,
      fields: { date: "2026-12-03", description: "legs", sort_key: "b0" },
    });
    await push({ entity: "todo", kind: "update", id: instance.id, base_version: 2, fields: { date: "2026-12-04" } });
    const row = (await pull()).todos.find((t) => t.id === instance.id)!;
    expect(row).toMatchObject({ date: "2026-12-04", description: "legs", series_date: "2026-12-02" });
    // sort_key counts as a user change too (it keeps the instance through a rule change)
    expect([...row.overridden_fields].sort()).toEqual(["date", "description", "sort_key"]);
  });

  it("does not record dropped fields as overrides", async () => {
    const { instance } = await newSeriesWithInstance();
    await pushOther({ entity: "todo", kind: "update", id: instance.id, base_version: 1, fields: { start_time: "07:00" } });
    await push({ entity: "todo", kind: "update", id: instance.id, base_version: 1, fields: { start_time: "08:00" } });
    expect((await pull()).todos.find((t) => t.id === instance.id)!.overridden_fields).toEqual(["start_time"]);
  });

  it("hands every applied series op to the series hook, inside the push transaction", async () => {
    seen.length = 0;
    const { seriesId } = await newSeriesWithInstance();
    await pushOther({ entity: "series", kind: "update", id: seriesId, base_version: 1, fields: { title: "Run" } });
    await push({ entity: "series", kind: "update", id: seriesId, base_version: 1, fields: { title: "Stale" } }); // dropped
    await push({ entity: "series", kind: "delete", id: seriesId, base_version: 2 });
    await push({ entity: "series", kind: "update", id: seriesId, base_version: 3, fields: { title: "Too late" } }); // dropped

    expect(seen.map((e) => [e.op.kind, e.changed])).toEqual([
      ["create", expect.arrayContaining(["title", "rule_type", "start_date"])],
      ["update", ["title"]],
      ["delete", ["deleted_at"]],
    ]);
    expect(seen[1]!.series).toMatchObject({ id: seriesId, title: "Run", version: 2 });
    expect(seen[1]!.before).toMatchObject({ title: "Gym", version: 1 });
    expect(seen[2]!.writer).toBe(device); // the hook's changes count as the pushing device's
  });
});

describe.skipIf(!DATABASE_URL)("a push with an op the server can't apply", () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    pool = await freshDb();
    const userId = await createUser(pool, "me@example.com", "pw");
    token = await createSession(pool, userId, "test");
    // A series titled "Boom" makes Postgres fail inside the op's transaction.
    const onSeriesOp: SeriesHook = async ({ client, series }) => {
      if (series.title === "Boom") await client.query("SELECT 1/0");
      // Failures that are not the op's fault: a schema bug, a lock timeout, a dropped socket.
      if (series.title === "Schema bug") await client.query("SELECT no_such_column FROM series");
      if (series.title === "Lock timeout") throw Object.assign(new Error("lock not available"), { code: "55P03" });
      if (series.title === "Socket") throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    };
    app = await buildApp({ pool, onSeriesOp });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  async function pushRaw(ops: object[]) {
    return app.inject({ method: "POST", url: "/sync/push", headers: { authorization: `Bearer ${token}` }, payload: { device_id: randomUUID(), ops } });
  }
  const todoCreate = (fields: object) => ({
    op_id: randomUUID(),
    entity: "todo",
    kind: "create",
    id: randomUUID(),
    fields: { title: "T", sort_key: "a0", ...fields },
  });
  const pullAll = async () =>
    (await app.inject({ method: "GET", url: "/sync/pull?since=0", headers: { authorization: `Bearer ${token}` } })).json() as PullResponse;

  it("rejects an op that fails in Postgres on its own, records it, and applies the ops after it", async () => {
    const before = todoCreate({});
    const boom = {
      op_id: randomUUID(),
      entity: "series",
      kind: "create",
      id: randomUUID(),
      fields: { title: "Boom", rule_type: "daily", start_date: "2026-12-02" },
    };
    const after = todoCreate({});
    const res = await pushRaw([before, boom, after]);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as PushResponse).results).toEqual([
      expect.objectContaining({ op_id: before.op_id, status: "applied" }),
      expect.objectContaining({ op_id: boom.op_id, status: "rejected", reason: expect.any(String) }),
      expect.objectContaining({ op_id: after.op_id, status: "applied" }),
    ]);
    const pulled = await pullAll();
    expect(pulled.series.map((s) => s.id)).not.toContain(boom.id);
    expect(pulled.todos.map((t) => t.id)).toEqual(expect.arrayContaining([before.id, after.id]));

    // Its op_id is recorded: a retry gets the same rejection rather than failing again.
    const retry = await pushRaw([boom]);
    expect((retry.json() as PushResponse).results[0]).toEqual((res.json() as PushResponse).results[1]);
  });

  it.each(["Schema bug", "Lock timeout", "Socket"])(
    "fails the whole push, recording nothing, when an op fails for a reason other than its data (%s)",
    async (title) => {
      const before = todoCreate({});
      const op = {
        op_id: randomUUID(),
        entity: "series",
        kind: "create",
        id: randomUUID(),
        fields: { title, rule_type: "daily", start_date: "2026-12-02" },
      };
      const res = await pushRaw([before, op]);
      expect(res.statusCode).toBe(500);
      // Not recorded as processed: a later retry applies it once the fault is gone.
      const { rowCount } = await pool.query("SELECT 1 FROM processed_ops WHERE op_id = $1", [op.op_id]);
      expect(rowCount).toBe(0);
      expect((await pullAll()).series.map((s) => s.id)).not.toContain(op.id);
    },
  );

  it("rejects an op that fails validation on its own (e.g. queued by an older client)", async () => {
    const before = todoCreate({});
    const tooBig = todoCreate({ duration_min: 3_000_000_000 });
    const after = todoCreate({});
    const res = await pushRaw([before, tooBig, after]);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as PushResponse).results.map((r) => [r.op_id, r.status])).toEqual([
      [before.op_id, "applied"],
      [tooBig.op_id, "rejected"],
      [after.op_id, "applied"],
    ]);
    const retry = await pushRaw([tooBig]);
    expect((retry.json() as PushResponse).results[0]).toEqual((res.json() as PushResponse).results[1]);
  });

  it("still refuses a malformed request as a whole", async () => {
    expect((await pushRaw([{ entity: "todo" }])).statusCode).toBe(400);
    expect((await pushRaw(Array.from({ length: 1001 }, () => todoCreate({})))).statusCode).toBe(400);
  });
});
