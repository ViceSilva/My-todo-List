// Pure planner logic for the one day on screen. Column ordering and drops live in @todo/core.
export { endKey, orderBacklog, orderDay, planDrop } from "@todo/core";

/** A column as shown: completed todos last (order otherwise kept), or left out when `hideDone`. */
export function shown<T extends { done: boolean }>(todos: T[], hideDone: boolean): T[] {
  const open = todos.filter((t) => !t.done);
  return hideDone ? open : [...open, ...todos.filter((t) => t.done)];
}
