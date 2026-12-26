import { describe, expect, it, vi } from "vitest";
import type { Todo } from "@todo/core";
import { createReminders } from "./reminders.ts";

const at = (over: Partial<Todo>) => ({ id: "1", title: "Dentist", start_time: "09:00", done: false, description: null, ...over }) as Todo;

describe("reminders", () => {
  // Chile is UTC-3 in December.
  const run = async (todos: Todo[], clock: string[]) => {
    const notify = vi.fn();
    let now = new Date();
    const tick = createReminders({ todayTodos: async () => todos, notify, now: () => now });
    for (const c of clock) {
      now = new Date(`2026-12-01T${c}:00-03:00`);
      await tick();
    }
    return notify;
  };

  it("announces a timed todo once, when its time arrives", async () => {
    const notify = await run([at({})], ["08:59", "09:00", "09:01"]);
    expect(notify.mock.calls).toEqual([["Dentist", "09:00"]]);
  });

  it("skips done todos, untimed todos and times long past", async () => {
    const notify = await run([at({ done: true }), at({ id: "2", start_time: null }), at({ id: "3", start_time: "07:00" })], ["09:00"]);
    expect(notify).not.toHaveBeenCalled();
  });
});
