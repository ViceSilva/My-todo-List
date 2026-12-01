import type pg from "pg";
import {
  addOverrides,
  ENTITY_TABLE as TABLE,
  Op,
  type OpResult,
  type FieldVersion,
  type OverriddenField,
  type PullResponse,
  type Series,
} from "@todo/core";

// Server side of docs/architecture.md > Sync protocol and Conflict rules (ADR 0001).

/** Arbitrary key for the advisory lock that serializes every sync write. */
const SYNC_LOCK = 4_000_404;

/**
 * Runs `fn` in a transaction that holds the sync write lock. Every write that takes
 * a `seq` (pushes, server jobs) must go through here: serializing them makes rows
 * commit in `seq` order, so a pull can never skip a row committed after its cursor.
 */
export async function withSyncTx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [SYNC_LOCK]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** The user's latest `seq` across every synced table (0 if none). */
export async function currentSeq(db: pg.Pool | pg.PoolClient, userId: string): Promise<number> {
  const { rows } = await db.query<{ seq: number }>(
    `SELECT GREATEST(
       (SELECT max(seq) FROM categories WHERE user_id = $1),
       (SELECT max(seq) FROM series WHERE user_id = $1),
       (SELECT max(seq) FROM todos WHERE user_id = $1),
       0)::bigint AS seq`,
    [userId],
  );
  return rows[0]!.seq;
}

/** Every row of the user's (tombstones included) with `seq > since`, and the new cursor. */
export async function pull(pool: pg.Pool, userId: string, since: number): Promise<PullResponse> {
  // Read in one snapshot so the cursor matches the rows returned.
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const rowsOf = async (table: string) => {
      const { rows } = await client.query(`SELECT * FROM ${table} WHERE user_id = $1 AND seq > $2 ORDER BY seq`, [
        userId,
        since,
      ]);
      return rows.map(({ user_id: _, ...row }) => row);
    };
    const categories = await rowsOf("categories");
    const series = await rowsOf("series");
    const todos = await rowsOf("todos");
    const seq = Math.max(since, await currentSeq(client, userId));
    await client.query("COMMIT");
    return { seq, categories, series, todos } as PullResponse;
  } finally {
    client.release();
  }
}

interface Row {
  id: string;
  version: number;
  field_versions: Record<string, FieldVersion>;
  deleted_at: Date | null;
  [column: string]: unknown;
}

/** A `series` row as read from Postgres. */
export type SeriesRow = Omit<Series, "deleted_at"> & { deleted_at: Date | null };

/** A series op the server applied, handed to the series hook inside the push transaction. */
export interface SeriesOpEvent {
  client: pg.PoolClient;
  userId: string;
  /** The pushing device's id: the hook's changes are made on its behalf and recorded as its own. */
  writer: string;
  op: Extract<Op, { entity: "series" }>;
  /** The series row before the op (null for a create). */
  before: SeriesRow | null;
  /** The series row after the op (version, field_versions and seq already bumped). */
  series: SeriesRow;
  /** Fields the op changed (`deleted_at` for a delete; every given field for a create). */
  changed: string[];
}
/** Seam for ticket 05: generates, propagates and tombstones instances for a series op. */
export type SeriesHook = (event: SeriesOpEvent) => Promise<void>;

export interface ApplyHooks {
  onSeriesOp?: SeriesHook;
}

/**
 * SQLSTATE classes caused by the op's own data: 22 data_exception (out of range, bad format)
 * and 23 integrity_constraint_violation. Retrying such an op can never succeed.
 */
const OP_FAULT_SQLSTATE = new Set(["22", "23"]);

/**
 * The SQLSTATE if a Postgres error is the op's own fault. Anything else (connection, lock,
 * schema or server bugs, Node errors like EPIPE) fails the push so the client retries later,
 * rather than permanently rejecting and undoing the user's edit.
 */
function opCannotApply(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !/^[0-9A-Z]{5}$/.test(code)) return null;
  return OP_FAULT_SQLSTATE.has(code.slice(0, 2)) ? code : null;
}

/**
 * Validates and applies one pushed op in its own transaction. An op that is invalid or that
 * Postgres refuses is `rejected` (its op_id still recorded), so it can't block the ops after it;
 * transient failures still throw and fail the push, so the client retries.
 */
export async function pushOp(
  pool: pg.Pool,
  { userId, writer }: Pusher,
  raw: { op_id: string },
  hooks: ApplyHooks & { onReject?: (opId: string, err: unknown) => void } = {},
): Promise<OpResult> {
  const parsed = Op.safeParse(raw);
  if (!parsed.success) {
    hooks.onReject?.(raw.op_id, parsed.error);
    return reject(pool, userId, raw.op_id, "invalid");
  }
  try {
    return await withSyncTx(pool, (tx) => applyOp(tx, { userId, writer }, parsed.data, hooks));
  } catch (err) {
    const code = opCannotApply(err);
    if (!code) throw err;
    hooks.onReject?.(raw.op_id, err);
    return reject(pool, userId, raw.op_id, `db_error:${code}`);
  }
}

async function reject(pool: pg.Pool, userId: string, opId: string, reason: string): Promise<OpResult> {
  return (await recordOp(pool, userId, { op_id: opId, status: "rejected", reason })) ?? previousResult(pool, userId, opId);
}

/**
 * Records an op as processed with its answer. Returns the answer, or null if the op_id was
 * already processed (then the caller answers with `previousResult`).
 */
async function recordOp(db: pg.Pool | pg.PoolClient, userId: string, result: OpResult): Promise<OpResult | null> {
  const { rowCount } = await db.query(
    "INSERT INTO processed_ops (op_id, user_id, result) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [result.op_id, userId, JSON.stringify(result)],
  );
  return rowCount ? result : null;
}

/**
 * The answer an already processed op got the first time, so a retry (lost response, push
 * failing partway) gets exactly the same answer and the client handles it the same way.
 */
async function previousResult(db: pg.Pool | pg.PoolClient, userId: string, opId: string): Promise<OpResult> {
  const { rows } = await db.query<{ result: OpResult | null }>(
    "SELECT result FROM processed_ops WHERE op_id = $1 AND user_id = $2",
    [opId, userId],
  );
  // No stored answer: processed before answers were kept, or by another user (whose answer isn't ours).
  return rows[0]?.result ?? { op_id: opId, status: "skipped" };
}

/**
 * Who pushed an op: the user, and the writer (the pushing device's id) whose own earlier
 * changes it may override. Every change made while applying the op is recorded as this writer's.
 */
export interface Pusher {
  userId: string;
  writer: string;
}

/** Applies one pushed op under the conflict rules. Call inside `withSyncTx`. */
export async function applyOp(
  client: pg.PoolClient,
  pusher: Pusher,
  op: Op,
  hooks: ApplyHooks = {},
): Promise<OpResult> {
  const { userId } = pusher;
  const { rowCount: seen } = await client.query("SELECT 1 FROM processed_ops WHERE op_id = $1", [op.op_id]);
  if (seen) return previousResult(client, userId, op.op_id);

  const { result, before, changed } = await applyRules(client, pusher, op);
  if (op.entity === "series" && changed.length > 0 && hooks.onSeriesOp) {
    const series = (await lockRow(client, "series", userId, op.id)) as unknown as SeriesRow;
    await hooks.onSeriesOp({
      client,
      userId,
      writer: pusher.writer,
      op,
      before: before as unknown as SeriesRow | null,
      series,
      changed,
    });
  }
  let answer: OpResult = { op_id: op.op_id, ...result };
  if (result.status === "applied") {
    // Read after the hook, which may bump the row again within this transaction.
    const after = await lockRow(client, TABLE[op.entity], userId, op.id);
    answer = { ...answer, versions: { from: before?.version ?? 0, to: after!.version } };
  }
  // Every sync write holds the advisory lock, so nothing else recorded this op_id meanwhile.
  return (await recordOp(client, userId, answer)) ?? previousResult(client, userId, op.op_id);
}

interface Outcome {
  result: Omit<OpResult, "op_id">;
  before: Row | null;
  changed: string[];
}

function outcome(
  status: OpResult["status"],
  extra: { before?: Row; changed?: string[] } & Omit<OpResult, "op_id" | "status"> = {},
): Outcome {
  const { before = null, changed = [], ...result } = extra;
  return { result: { status, ...result }, before, changed };
}

/**
 * Whether a field changed after `base` by anyone but `writer`: another device or a server
 * job. The pushing device's own earlier changes never make its later edits stale.
 */
function changedByOther(fv: FieldVersion | undefined, base: number, writer: string): boolean {
  return fv !== undefined && fv.version > base && fv.by !== writer;
}

async function applyRules(client: pg.PoolClient, { userId, writer }: Pusher, op: Op): Promise<Outcome> {
  const table = TABLE[op.entity];

  if (op.kind === "create") {
    const fields: Record<string, unknown> = { ...op.fields };
    if ("category_id" in fields) fields.category_id = await liveCategory(client, userId, fields.category_id);
    const cols = Object.keys(fields);
    const { rowCount } = await client.query(
      `INSERT INTO ${table} (id, user_id, seq, ${cols.join(", ")})
       VALUES ($1, $2, nextval('sync_seq'), ${cols.map((_, i) => `$${i + 3}`).join(", ")})
       ON CONFLICT (id) DO NOTHING`,
      [op.id, userId, ...cols.map((c) => fields[c])],
    );
    return rowCount ? outcome("applied", { changed: cols }) : outcome("dropped", { reason: "exists" });
  }

  const row = await lockRow(client, table, userId, op.id);
  if (!row) return outcome("dropped", { reason: "not_found" });
  if (row.deleted_at) return outcome("dropped", { reason: "deleted" });

  if (op.kind === "delete") {
    // Delete always wins, whatever the base version.
    const now = new Date();
    await writeRow(
      client,
      table,
      row,
      op.entity === "todo" ? { deleted_at: now, deleted_by: "user" } : { deleted_at: now },
      writer,
    );
    if (op.entity === "category") {
      // Its todos and series become uncategorized.
      for (const t of ["todos", "series"]) {
        const { rows } = await client.query<Row>(
          `SELECT * FROM ${t} WHERE user_id = $1 AND category_id = $2 AND deleted_at IS NULL FOR UPDATE`,
          [userId, op.id],
        );
        for (const r of rows) await writeRow(client, t, r, { category_id: null }, writer);
      }
    }
    return outcome("applied", { before: row, changed: ["deleted_at"] });
  }

  if (op.kind === "set_done") {
    // No competing done change: apply as is. Both sides changed it: done wins.
    const conflict = changedByOther(row.field_versions.done, op.base_version, writer);
    const done = conflict ? (row.done as boolean) || op.done : op.done;
    if (conflict && done !== op.done) return outcome("dropped", { dropped_fields: ["done"] });
    const changes: Record<string, unknown> = { done };
    if (row.series_id != null) {
      // A user done change counts as touching the instance (ADR 0002), though it never propagates.
      const current = row.overridden_fields as OverriddenField[];
      const overrides = addOverrides(current, ["done"]);
      if (overrides !== current) changes.overridden_fields = overrides;
    }
    await writeRow(client, table, row, changes, writer);
    return outcome("applied", { before: row, changed: ["done"] });
  }

  // update
  const isInstance = op.entity === "todo" && row.series_id != null;
  if (isInstance && "title" in op.fields) return outcome("rejected", { reason: "instance_title" });

  // Each field applies unless another device or a server job changed it since base_version.
  const changes: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [field, value] of Object.entries(op.fields)) {
    if (value === undefined) continue;
    if (changedByOther(row.field_versions[field], op.base_version, writer)) dropped.push(field);
    else changes[field] = value;
  }
  const changed = Object.keys(changes);
  if (changed.length === 0) return outcome("dropped", { dropped_fields: dropped });

  if ("category_id" in changes) changes.category_id = await liveCategory(client, userId, changes.category_id);
  if (isInstance) {
    const current = row.overridden_fields as OverriddenField[];
    const overrides = addOverrides(current, changed);
    if (overrides !== current) changes.overridden_fields = overrides;
  }
  await writeRow(client, table, row, changes, writer);
  return outcome("applied", { before: row, changed, dropped_fields: dropped });
}

async function lockRow(client: pg.PoolClient, table: string, userId: string, id: string): Promise<Row | null> {
  const { rows } = await client.query<Row>(`SELECT * FROM ${table} WHERE id = $1 AND user_id = $2 FOR UPDATE`, [
    id,
    userId,
  ]);
  return rows[0] ?? null;
}

/** The category id if it is one of the user's live categories; otherwise null (uncategorized). */
async function liveCategory(client: pg.PoolClient, userId: string, categoryId: unknown): Promise<string | null> {
  if (typeof categoryId !== "string") return null;
  const { rowCount } = await client.query(
    // FOR SHARE: a concurrent category delete can't slip in before this row commits.
    "SELECT 1 FROM categories WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR SHARE",
    [categoryId, userId],
  );
  return rowCount ? categoryId : null;
}

/**
 * Writes `changes` to a locked row: version += 1, seq = next, and every changed field's
 * field_versions entry = `{ version: new version, by }`, where `by` is the pushing device's
 * id (also for changes made on behalf of its op, like series propagation), or `SERVER_WRITER`
 * for the server's own jobs. Jobs must use this too, so a stale client edit loses only the
 * fields a job (or another device) touched.
 */
export async function writeRow(
  client: pg.PoolClient,
  table: string,
  row: Pick<Row, "id" | "version" | "field_versions">,
  changes: Record<string, unknown>,
  by: string,
): Promise<void> {
  const version = row.version + 1;
  const fieldVersions = { ...row.field_versions };
  for (const field of Object.keys(changes)) fieldVersions[field] = { version, by };
  const cols = Object.keys(changes);
  await client.query(
    `UPDATE ${table}
        SET ${cols.map((c, i) => `${c} = $${i + 4}, `).join("")}
            version = $2, field_versions = $3, seq = nextval('sync_seq')
      WHERE id = $1`,
    [row.id, version, JSON.stringify(fieldVersions), ...cols.map((c) => changes[c])],
  );
}
