import { z } from "zod";

// Field names match the data model in docs/architecture.md (snake_case, as stored).

// Every value must fit its Postgres column: one the server can't store would fail the op.

/** Calendar date `YYYY-MM-DD` (validated as a real date; Postgres has no year 0000). */
export const LocalDateSchema = z.iso.date().refine((d) => !d.startsWith("0000"), "year 0000 is not a date");
/** Postgres `integer`. */
const INT4_MAX = 2_147_483_647;
/** A string Postgres `text` accepts (no NUL character), at most `max` characters. */
const dbText = (max: number) => z.string().max(max).refine((s) => !s.includes("\u0000"), "contains a NUL character");
export const TITLE_MAX = 1000;
export const DESCRIPTION_MAX = 100_000;
export const SORT_KEY_MAX = 10_000;
/** Time of day `HH:MM`, 24-hour. */
export const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const OverdueBehavior = z.enum(["move_forward", "stay"]);
export type OverdueBehavior = z.infer<typeof OverdueBehavior>;

/** `FieldVersion.by` for changes the server makes on its own (nightly rollover, window extension). */
export const SERVER_WRITER = "server";

/**
 * When a field last changed and who changed it: the device id of the device whose push
 * changed it (changes made while applying its op, like series propagation, included), or
 * `SERVER_WRITER`. A stale edit loses a field only to another writer (ADR 0001).
 */
export const FieldVersion = z.object({ version: z.number().int().nonnegative(), by: z.string().min(1) });
export type FieldVersion = z.infer<typeof FieldVersion>;

/** Columns every synced table (categories, series, todos) carries. */
const syncColumns = {
  id: z.uuid(),
  version: z.number().int().nonnegative(),
  /** Field name -> when it last changed and who changed it (`done` included). */
  field_versions: z.record(z.string(), FieldVersion),
  /** Pull cursor from the server's global sequence. */
  seq: z.number().int().nonnegative(),
  /** Tombstone; rows are never hard-deleted. */
  deleted_at: z.iso.datetime({ offset: true }).nullable(),
};

/** Fields shared by a series and its instances. */
const todoFields = {
  title: dbText(TITLE_MAX).min(1),
  description: dbText(DESCRIPTION_MAX).nullable(),
  start_time: TimeOfDay.nullable(),
  duration_min: z.number().int().positive().max(INT4_MAX).nullable(),
  category_id: z.uuid().nullable(),
};

export const Category = z.object({
  ...syncColumns,
  name: dbText(TITLE_MAX).min(1),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export type Category = z.infer<typeof Category>;

export const RuleType = z.enum(["daily", "workdays", "weekdays", "biweekly", "monthly"]);
export type RuleType = z.infer<typeof RuleType>;

/** ISO day of week: 1 = Monday … 7 = Sunday. */
export const Weekday = z.number().int().min(1).max(7);

export const Series = z.object({
  ...syncColumns,
  ...todoFields,
  overdue_behavior: OverdueBehavior.default("stay"),
  rule_type: RuleType,
  /** At most one entry per ISO weekday, so a row can't be padded to megabytes. */
  weekdays: z.array(Weekday).max(7),
  /** 1–4, or −1 for the last such weekday of the month. */
  monthly_ordinal: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(-1)]).nullable(),
  /** Monday of the first instance's week (biweekly). */
  anchor_week: LocalDateSchema.nullable(),
  start_date: LocalDateSchema,
  generated_until: LocalDateSchema.nullable(),
});
export type Series = z.infer<typeof Series>;

/** Instance fields the user can change; series edits skip the ones listed. */
export const OverridableField = z.enum([
  "date",
  "start_time",
  "duration_min",
  "category_id",
  "description",
  "overdue_behavior",
]);
export type OverridableField = z.infer<typeof OverridableField>;

/**
 * What `overridden_fields` can list: the overridable fields, plus `done` and `sort_key`. Those
 * two never come from the series, but a user change to them still counts as touching the
 * instance, so a rule change keeps it (ADR 0002).
 */
export const OverriddenField = z.enum([...OverridableField.options, "done", "sort_key"]);
export type OverriddenField = z.infer<typeof OverriddenField>;
const OVERRIDDEN = new Set<string>(OverriddenField.options);

/** `current` plus the given changed fields that count as user overrides (same array if none are new). */
export function addOverrides(current: OverriddenField[], changed: readonly string[]): OverriddenField[] {
  const added = changed.filter((f): f is OverriddenField => OVERRIDDEN.has(f) && !current.includes(f as OverriddenField));
  return added.length === 0 ? current : [...current, ...new Set(added)];
}

/** Fields an instance copies from its series when generated. */
export const SERIES_COPIED_FIELDS = [...(Object.keys(todoFields) as (keyof typeof todoFields)[]), "overdue_behavior"] as const;
export type SeriesCopiedField = (typeof SERIES_COPIED_FIELDS)[number];
/** Series fields a series edit copies to instances that don't override them (the title goes everywhere instead). */
export const SERIES_PROPAGATED_FIELDS = SERIES_COPIED_FIELDS.filter(
  (f): f is Exclude<SeriesCopiedField, "title"> => f !== "title",
);

export const Todo = z.object({
  ...syncColumns,
  ...todoFields,
  overdue_behavior: OverdueBehavior,
  /** null = backlog. */
  date: LocalDateSchema.nullable(),
  sort_key: dbText(SORT_KEY_MAX).min(1),
  done: z.boolean(),
  series_id: z.uuid().nullable(),
  /** Scheduled date: the date the rule produced; never changes. */
  series_date: LocalDateSchema.nullable(),
  overridden_fields: z.array(OverriddenField),
  deleted_by: z.enum(["user", "system"]).nullable(),
});
export type Todo = z.infer<typeof Todo>;
