import { addDays, compareKeyed, keyAfter, placeAt, weekStart, type Keyed, type LocalDate, type Todo } from "@todo/core";

// Pure planner logic: which days a view shows, column ordering, and where a drop lands.

import type { View } from "../shared/settings.ts";
export type { View };

const COLUMNS: Record<View, number> = { week: 7, workweek: 5, day: 1 };

/** The days of the chunk of `view` that contains `date`. */
export function chunkDays(view: View, date: LocalDate): LocalDate[] {
  const first = view === "day" ? date : weekStart(date);
  return Array.from({ length: COLUMNS[view] }, (_, i) => addDays(first, i));
}

/** `date` moved by one chunk of `view` (a week, or a day in the day view). */
export function stepChunk(view: View, date: LocalDate, dir: 1 | -1): LocalDate {
  return addDays(date, dir * (view === "day" ? 1 : 7));
}

/** A day column: untimed todos by sort_key (then id), then timed todos by start time. */
export function orderDay(todos: Todo[]): Todo[] {
  const untimed = todos.filter((t) => !t.start_time).sort(compareKeyed);
  const timed = todos.filter((t) => t.start_time).sort((a, b) => a.start_time!.localeCompare(b.start_time!) || compareKeyed(a, b));
  return [...untimed, ...timed];
}

/** The backlog: every todo in manual order; start time is ignored. */
export function orderBacklog(todos: Todo[]): Todo[] {
  return [...todos].sort(compareKeyed);
}

/** Sort key for a new todo at the end of a column's manual order (untimed todos on a day). */
export function endKey(column: Todo[], onDay: boolean): string {
  const manual = orderBacklog(onDay ? column.filter((t) => !t.start_time) : column);
  return keyAfter(manual[manual.length - 1]?.sort_key ?? null);
}

/** Where a drop lands: column `date` (null = backlog), above `before` (null = end of the column). */
export type DropTarget = { date: LocalDate | null; before: Todo | null };

/**
 * The move for dropping `moving` on `target`, whose column currently holds `column`,
 * or null when nothing would change. On a day only untimed todos have a manual order,
 * so a drop on a timed todo (or the column) lands after the last untimed one, and a
 * timed todo can't be reordered within its own day. `rekey`: todos of the column that
 * share a sort key with the drop's neighbours and need a new one (apply them first).
 */
export function planDrop(
  moving: Todo,
  target: DropTarget,
  column: Todo[],
): { date: LocalDate | null; sort_key: string; rekey: Keyed[] } | null {
  const sameColumn = moving.date === target.date;
  const onDay = target.date !== null;
  if (target.before?.id === moving.id) return null;
  if (onDay && sameColumn && moving.start_time) return null;

  // The todos with a manual order in the target column, in that order.
  const manual = orderBacklog(onDay ? column.filter((t) => !t.start_time) : column);
  const others = manual.filter((t) => t.id !== moving.id);
  const beforeAt = target.before ? others.findIndex((t) => t.id === target.before!.id) : -1;
  const at = beforeAt === -1 ? others.length : beforeAt;
  const prev = others[at - 1] ?? null;
  const next = others[at] ?? null;

  const i = manual.findIndex((t) => t.id === moving.id);
  if (sameColumn && i !== -1 && (manual[i - 1] ?? null) === prev && (manual[i + 1] ?? null) === next) return null;
  return { date: target.date, ...placeAt(others, at, moving.id) };
}
