import { z } from "zod";
import { Category, OverdueBehavior, Series, Todo } from "./schemas.ts";
import type { Table } from "./storage.ts";

// Sync protocol: docs/architecture.md > Sync protocol. A client queues ops in its
// outbox and pushes them in order; the server applies each under the conflict rules.

export const Entity = z.enum(["todo", "series", "category"]);
export type Entity = z.infer<typeof Entity>;

/** The table (server and client storage alike) that holds each entity's rows. */
export const ENTITY_TABLE = { todo: "todos", series: "series", category: "categories" } as const satisfies Record<Entity, Table>;

const T = Todo.shape;
const S = Series.shape;
const C = Category.shape;

/** Fields a client may change with `update`, per entity (`done` goes through `set_done`). */
const todoEditable = {
  title: T.title,
  description: T.description,
  start_time: T.start_time,
  duration_min: T.duration_min,
  category_id: T.category_id,
  overdue_behavior: OverdueBehavior,
  date: T.date,
  sort_key: T.sort_key,
};
const seriesEditable = {
  title: S.title,
  description: S.description,
  start_time: S.start_time,
  duration_min: S.duration_min,
  category_id: S.category_id,
  overdue_behavior: OverdueBehavior,
  rule_type: S.rule_type,
  weekdays: S.weekdays,
  monthly_ordinal: S.monthly_ordinal,
  anchor_week: S.anchor_week,
  start_date: S.start_date,
};
const categoryEditable = { name: C.name, color: C.color };

export const TodoCreateFields = z.strictObject({
  title: T.title,
  description: T.description.default(null),
  start_time: T.start_time.default(null),
  duration_min: T.duration_min.default(null),
  category_id: T.category_id.default(null),
  overdue_behavior: OverdueBehavior.default("move_forward"),
  date: T.date.default(null),
  sort_key: T.sort_key,
  done: z.boolean().default(false),
});
export const SeriesCreateFields = z.strictObject({
  title: S.title,
  description: S.description.default(null),
  start_time: S.start_time.default(null),
  duration_min: S.duration_min.default(null),
  category_id: S.category_id.default(null),
  overdue_behavior: OverdueBehavior.default("stay"),
  rule_type: S.rule_type,
  weekdays: S.weekdays.default([]),
  monthly_ordinal: S.monthly_ordinal.default(null),
  anchor_week: S.anchor_week.default(null),
  start_date: S.start_date,
});
export const CategoryCreateFields = z.strictObject(categoryEditable);

export const TodoUpdateFields = z.strictObject(todoEditable).partial();
export const SeriesUpdateFields = z.strictObject(seriesEditable).partial();
export const CategoryUpdateFields = z.strictObject(categoryEditable).partial();

const base = { op_id: z.uuid(), id: z.uuid() };
const versioned = { ...base, base_version: z.number().int().nonnegative() };

function opsFor<E extends Entity, C extends z.ZodType, U extends z.ZodType>(entity: E, create: C, update: U) {
  return [
    z.object({ ...base, entity: z.literal(entity), kind: z.literal("create"), fields: create }),
    z.object({ ...versioned, entity: z.literal(entity), kind: z.literal("update"), fields: update }),
    z.object({ ...versioned, entity: z.literal(entity), kind: z.literal("delete") }),
  ] as const;
}

export const Op = z.union([
  ...opsFor("todo", TodoCreateFields, TodoUpdateFields),
  z.object({ ...versioned, entity: z.literal("todo"), kind: z.literal("set_done"), done: z.boolean() }),
  ...opsFor("series", SeriesCreateFields, SeriesUpdateFields),
  ...opsFor("category", CategoryCreateFields, CategoryUpdateFields),
]);
export type Op = z.infer<typeof Op>;
export type OpKind = Op["kind"];

/** Most ops one push may carry; clients push a longer outbox in chunks. */
export const PUSH_MAX_OPS = 1000;

/**
 * The pushing device's id: generated once per local database and kept across sign-ins, so
 * the server can tell this device's own earlier changes from other writers' (ADR 0001).
 * Only identifies the writer; the server still authenticates by session.
 */
const DeviceId = z.uuid();

export const PushRequest = z.object({ device_id: DeviceId, ops: z.array(Op).max(PUSH_MAX_OPS) });
export type PushRequest = z.infer<typeof PushRequest>;

/**
 * What the server checks of a push as a whole. Each op is validated on its own, so one
 * invalid op (say, queued by an older client) is rejected alone instead of failing the push.
 */
export const PushEnvelope = z.object({
  device_id: DeviceId,
  ops: z.array(z.looseObject({ op_id: z.uuid() })).max(PUSH_MAX_OPS),
});

/**
 * Outcome of one op: `applied` (something changed), `skipped` (op_id already processed but its
 * first answer isn't known; a retried op normally gets its first answer again, verbatim),
 * `dropped` (no effect: row deleted, id already exists, or every field lost its conflict),
 * `rejected` (not allowed, e.g. renaming a series instance, or invalid / unstorable). Every
 * outcome is final: the client removes the op from its outbox and the next pull shows the
 * server's truth (for `rejected` the client re-pulls the row, since the server didn't touch it).
 */
export const OpStatus = z.enum(["applied", "skipped", "dropped", "rejected"]);
export type OpStatus = z.infer<typeof OpStatus>;

export const OpResult = z.object({
  op_id: z.uuid(),
  status: OpStatus,
  /** Fields of an update that lost to a newer change by another device or a server job. */
  dropped_fields: z.array(z.string()).optional(),
  reason: z.string().optional(),
  /**
   * For an applied op: the row's version before it (0 for a create) and after it. Every version
   * in between is the op's own (informational; conflicts are resolved on the server by writer).
   */
  versions: z.object({ from: z.number().int().nonnegative(), to: z.number().int().nonnegative() }).optional(),
});
export type OpResult = z.infer<typeof OpResult>;

export const PushResponse = z.object({ results: z.array(OpResult), seq: z.number().int().nonnegative() });
export type PushResponse = z.infer<typeof PushResponse>;

export const PullQuery = z.object({ since: z.coerce.number().int().nonnegative() });

/** Every row (tombstones included) with `seq > since`; `seq` is the new cursor. */
export const PullResponse = z.object({
  seq: z.number().int().nonnegative(),
  categories: z.array(Category),
  series: z.array(Series),
  todos: z.array(Todo),
});
export type PullResponse = z.infer<typeof PullResponse>;

/** Message the server sends over the WebSocket after every commit. */
export const SyncNotice = z.object({ type: z.literal("seq"), seq: z.number().int().nonnegative() });
export type SyncNotice = z.infer<typeof SyncNotice>;
