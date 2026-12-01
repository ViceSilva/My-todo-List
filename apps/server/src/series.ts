import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  addDays,
  keyAfter,
  scheduledDates,
  SERIES_COPIED_FIELDS,
  SERIES_PROPAGATED_FIELDS as PROPAGATED,
  today as localToday,
  windowEnd,
  type LocalDate,
  type OverriddenField,
  type SeriesCopiedField,
  SERVER_WRITER,
  type FieldVersion,
} from "@todo/core";
import { writeRow, type SeriesHook, type SeriesRow } from "./sync.ts";

// Series changes: docs/architecture.md > Series changes, ADR 0002.
// Changes made for a pushed series op are recorded as the pushing device's (`writer`), so its
// own later edits never lose to them (ADR 0001); only window extension writes `SERVER_WRITER`.

export interface SeriesHookOptions {
  /** Clock for "today" (Chile time); tests pass a fake one. */
  now?: () => Date;
}

/** The series hook for `buildApp({ onSeriesOp })`: generates, propagates and tombstones instances. */
export function seriesHook({ now = () => new Date() }: SeriesHookOptions = {}): SeriesHook {
  return async ({ client, userId, writer, op, series, changed }) => {
    const today = localToday(now());
    if (op.kind === "create") return extendWindow(client, userId, series, today);
    if (op.kind === "delete") return deleteInstances(client, userId, writer, series.id, today);

    const tomorrow = addDays(today, 1);
    await propagate(client, userId, writer, series, changed, tomorrow);
    if (changed.some((f) => RULE_FIELDS.has(f))) await reconcile(client, userId, writer, series, tomorrow, today);
  };
}

/** Fields that decide which dates the series produces. */
const RULE_FIELDS = new Set(["rule_type", "weekdays", "monthly_ordinal", "anchor_week", "start_date"]);

interface InstanceRow {
  id: string;
  version: number;
  field_versions: Record<string, FieldVersion>;
  series_date: LocalDate;
  /** Fields the user changed, `done` and `sort_key` included: any entry keeps it through a rule change. */
  overridden_fields: OverriddenField[];
  deleted_at: Date | null;
  deleted_by: "user" | "system" | null;
  done: boolean;
}

/**
 * Copies changed series fields to its live instances, one write per instance: the title to
 * every instance; other fields to instances from tomorrow on that don't override that field.
 */
async function propagate(
  client: pg.PoolClient,
  userId: string,
  writer: string,
  series: SeriesRow,
  changed: string[],
  tomorrow: LocalDate,
): Promise<void> {
  const renamed = changed.includes("title");
  const fields = PROPAGATED.filter((f) => changed.includes(f));
  if (!renamed && fields.length === 0) return;
  const { rows } = await client.query<InstanceRow>(
    `SELECT * FROM todos
      WHERE user_id = $1 AND series_id = $2 AND deleted_at IS NULL AND ($3 OR series_date >= $4)
      ORDER BY series_date FOR UPDATE`,
    [userId, series.id, renamed, tomorrow],
  );
  for (const row of rows) {
    const changes: Record<string, unknown> = renamed ? { title: series.title } : {};
    if (row.series_date >= tomorrow) {
      for (const f of fields) if (!row.overridden_fields.includes(f)) changes[f] = series[f];
    }
    if (Object.keys(changes).length > 0) await writeRow(client, "todos", row, changes, writer);
  }
}

/**
 * Rule change (ADR 0002): from tomorrow on, keeps instances that still match, tombstones
 * non-matching ones the user never touched (`deleted_by = system`), and generates the missing
 * dates, reviving system tombstones but never user ones.
 */
async function reconcile(
  client: pg.PoolClient,
  userId: string,
  writer: string,
  series: SeriesRow,
  tomorrow: LocalDate,
  today: LocalDate,
): Promise<void> {
  const end = windowEnd(today);
  const from = tomorrow > series.start_date ? tomorrow : series.start_date;
  const wanted = new Set(scheduledDates(series, from, end));

  const { rows } = await client.query<InstanceRow>(
    "SELECT * FROM todos WHERE user_id = $1 AND series_id = $2 AND series_date >= $3 ORDER BY series_date FOR UPDATE",
    [userId, series.id, tomorrow],
  );
  const existing = new Map(rows.map((r) => [r.series_date, r]));
  for (const row of rows) {
    if (row.deleted_at === null && !wanted.has(row.series_date) && row.overridden_fields.length === 0) {
      await writeRow(client, "todos", row, { deleted_at: new Date(), deleted_by: "system" }, writer);
    }
  }

  const missing: LocalDate[] = [];
  const lastKeys = await lastSortKeys(client, userId, [...wanted]);
  for (const date of wanted) {
    const row = existing.get(date);
    if (!row) missing.push(date);
    else if (row.deleted_at !== null && row.deleted_by === "system") {
      // Never touched (or it wouldn't have been removed): reset it to a fresh instance.
      await writeRow(client, "todos", row, {
        ...instanceFields(series),
        date,
        sort_key: keyAfter(lastKeys.get(date) ?? null),
        deleted_at: null,
        deleted_by: null,
      }, writer);
    }
  }
  await insertInstances(client, userId, series, missing);
  if (series.generated_until !== end) {
    await writeRow(client, "series", series, { generated_until: end }, writer);
  }
}

/** Series delete: tombstones unfinished instances dated today or later or in the backlog. */
async function deleteInstances(
  client: pg.PoolClient,
  userId: string,
  writer: string,
  seriesId: string,
  today: LocalDate,
) {
  const { rows } = await client.query<InstanceRow>(
    `SELECT * FROM todos
      WHERE user_id = $1 AND series_id = $2 AND deleted_at IS NULL AND NOT done
        AND (date IS NULL OR date >= $3)
      FOR UPDATE`,
    [userId, seriesId, today],
  );
  for (const row of rows) await writeRow(client, "todos", row, { deleted_at: new Date(), deleted_by: "system" }, writer);
}

/** The fields an instance copies from its series. */
function instanceFields(series: SeriesRow): Pick<SeriesRow, SeriesCopiedField> {
  return Object.fromEntries(SERIES_COPIED_FIELDS.map((f) => [f, series[f]])) as Pick<SeriesRow, SeriesCopiedField>;
}

/**
 * Generates the series' missing instances from max(today, start_date, generated_until + 1)
 * through windowEnd(today) and records the new `generated_until`. Dates that already have a
 * row (live or tombstoned) are left alone. Call inside `withSyncTx` with the series row locked;
 * the nightly window job (ticket 06) calls this for every live series.
 */
export async function extendWindow(
  client: pg.PoolClient,
  userId: string,
  series: SeriesRow,
  today: LocalDate,
): Promise<void> {
  const end = windowEnd(today);
  if (series.deleted_at || (series.generated_until !== null && series.generated_until >= end)) return;
  let from = today > series.start_date ? today : series.start_date;
  if (series.generated_until !== null && series.generated_until >= from) from = addDays(series.generated_until, 1);
  await insertInstances(client, userId, series, scheduledDates(series, from, end));
  await writeRow(client, "series", series, { generated_until: end }, SERVER_WRITER);
}

/** Inserts one live instance per date (skipping dates that already have a row), each after its day's todos. */
async function insertInstances(
  client: pg.PoolClient,
  userId: string,
  series: SeriesRow,
  dates: LocalDate[],
): Promise<void> {
  if (dates.length === 0) return;
  const lastKeys = await lastSortKeys(client, userId, dates);
  const f = instanceFields(series);
  for (const date of dates) {
    await client.query(
      `INSERT INTO todos (id, user_id, seq, title, description, start_time, duration_min, category_id,
                          overdue_behavior, date, sort_key, series_id, series_date)
       VALUES ($1, $2, nextval('sync_seq'), $3, $4, $5, $6, $7, $8, $9, $10, $11, $9)
       ON CONFLICT (series_id, series_date) DO NOTHING`,
      [
        randomUUID(),
        userId,
        f.title,
        f.description,
        f.start_time,
        f.duration_min,
        f.category_id,
        f.overdue_behavior,
        date,
        keyAfter(lastKeys.get(date) ?? null),
        series.id,
      ],
    );
  }
}

/** The highest sort_key among the user's live todos on each date. */
async function lastSortKeys(client: pg.PoolClient, userId: string, dates: LocalDate[]): Promise<Map<LocalDate, string>> {
  const { rows } = await client.query<{ date: LocalDate; key: string }>(
    `SELECT date, max(sort_key) AS key FROM todos
      WHERE user_id = $1 AND deleted_at IS NULL AND date = ANY($2::date[])
      GROUP BY date`,
    [userId, dates],
  );
  return new Map(rows.map((r) => [r.date, r.key]));
}
