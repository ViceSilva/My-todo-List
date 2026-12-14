import type pg from "pg";
import { keysBetween, SERVER_WRITER, today as localToday, windowEnd, type FieldVersion, type LocalDate } from "@todo/core";
import { extendWindow } from "./series.ts";
import { currentSeq, withSyncTx, writeRow, type SeriesRow } from "./sync.ts";

// Nightly job: docs/architecture.md > Server jobs and series logic > Nightly job.

export interface NightlyOptions {
  /** Clock; tests pass a fake one. */
  now?: () => Date;
  /** Told each affected user's latest seq after the job commits. */
  syncHub?: { notify(userId: string, seq: number): void };
}

interface RolloverRow {
  id: string;
  user_id: string;
  version: number;
  field_versions: Record<string, FieldVersion>;
}

const JOB = "nightly";
const RUN_AT_MS = 5 * 60_000; // 00:05 Santiago

/**
 * Runs rollover then window extension if tonight's run hasn't happened yet, and returns whether
 * it ran. A night's run is due from 00:05 Santiago: the date five minutes ago is later than the
 * last run (`job_runs`). Being date-based, this covers missed nights, the spring-forward night
 * (00:05 doesn't exist; it runs at 01:05) and repeated calls.
 */
export async function runNightlyIfDue(
  pool: pg.Pool,
  { now = () => new Date(), syncHub }: NightlyOptions = {},
): Promise<boolean> {
  const at = now();
  const due = localToday(new Date(at.getTime() - RUN_AT_MS));
  const today = localToday(at);
  const ran = await withSyncTx(pool, async (client) => {
    const { rows } = await client.query<{ last_run_date: LocalDate }>(
      "SELECT last_run_date FROM job_runs WHERE job_name = $1",
      [JOB],
    );
    if (rows[0] && rows[0].last_run_date >= due) return false;
    await rollover(client, today);
    await extendWindows(client, today);
    await client.query(
      `INSERT INTO job_runs (job_name, last_run_date) VALUES ($1, $2)
       ON CONFLICT (job_name) DO UPDATE SET last_run_date = EXCLUDED.last_run_date`,
      [JOB, today],
    );
    return true;
  });
  if (ran && syncHub) {
    const { rows: users } = await pool.query<{ id: string }>("SELECT id FROM users");
    for (const { id } of users) syncHub.notify(id, await currentSeq(pool, id));
  }
  return ran;
}

/**
 * Moves every unfinished move-forward todo dated before `today` to today, above today's
 * existing todos, keeping the moved todos' order (older date first, then old sort key).
 */
async function rollover(client: pg.PoolClient, today: LocalDate): Promise<void> {
  const { rows } = await client.query<RolloverRow>(
    `SELECT id, user_id, version, field_versions FROM todos
      WHERE date < $1 AND NOT done AND deleted_at IS NULL AND overdue_behavior = 'move_forward'
      ORDER BY user_id, date, sort_key, id FOR UPDATE`,
    [today],
  );
  const byUser = new Map<string, RolloverRow[]>();
  for (const row of rows) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
  for (const [userId, moved] of byUser) {
    const { rows: first } = await client.query<{ key: string | null }>(
      "SELECT min(sort_key) AS key FROM todos WHERE user_id = $1 AND date = $2 AND deleted_at IS NULL",
      [userId, today],
    );
    const keys = keysBetween(null, first[0]?.key ?? null, moved.length);
    for (const [i, row] of moved.entries()) {
      await writeRow(client, "todos", row, { date: today, sort_key: keys[i] }, SERVER_WRITER);
    }
  }
}

const SERIES_BATCH = 100;

/** Generates every live series' instances through windowEnd(today), a batch of rows at a time. */
async function extendWindows(client: pg.PoolClient, today: LocalDate): Promise<void> {
  const end = windowEnd(today);
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { rows } = await client.query<SeriesRow & { user_id: string }>(
      `SELECT * FROM series
        WHERE deleted_at IS NULL AND id > $1 AND (generated_until IS NULL OR generated_until < $2)
        ORDER BY id LIMIT $3 FOR UPDATE`,
      [after, end, SERIES_BATCH],
    );
    for (const series of rows) await extendWindow(client, series.user_id, series, today);
    if (rows.length < SERIES_BATCH) return;
    after = rows[rows.length - 1]!.id;
  }
}

export interface SchedulerOptions extends NightlyOptions {
  /** How often to check whether tonight's run is due (default one minute). */
  intervalMs?: number;
  onError?: (err: unknown) => void;
}

/**
 * Checks right away (the startup catch-up) and then every `intervalMs` whether the nightly
 * run is due, so it runs at 00:05 Santiago. Returns a function that stops the scheduler.
 */
export function startNightly(
  pool: pg.Pool,
  { intervalMs = 60_000, onError = (err) => console.error("nightly job failed", err), ...options }: SchedulerOptions = {},
): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runNightlyIfDue(pool, options);
    } catch (err) {
      onError(err);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, intervalMs);
  return () => clearInterval(timer);
}
