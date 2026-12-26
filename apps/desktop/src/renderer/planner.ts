import { addDays, weekStart, type LocalDate } from "@todo/core";

// Pure planner logic: which days a view shows. Column ordering and drops live in @todo/core.
export { endKey, orderBacklog, orderDay, planDrop, type DropTarget } from "@todo/core";

/** Droppable ids: one per todo (drop above it) and one per column (drop at its end). */
export const ON_TODO = "todo:";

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

/** A column as shown: completed todos last (order otherwise kept), or left out when `hideDone`. */
export function shown<T extends { done: boolean }>(todos: T[], hideDone: boolean): T[] {
  const open = todos.filter((t) => !t.done);
  return hideDone ? open : [...open, ...todos.filter((t) => t.done)];
}
