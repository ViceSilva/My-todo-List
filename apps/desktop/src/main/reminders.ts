import { TIME_ZONE, today, type Todo } from "@todo/core";

// Notifications for timed todos, as their start time arrives (Chile time).

/** How long after its start a todo can still be announced (covers sleep and a slow tick). */
const LATE_MINUTES = 5;

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function createReminders(deps: {
  todayTodos: (date: string) => Promise<Todo[]>;
  notify: (title: string, body: string) => void;
  now?: () => Date;
}) {
  const sent = new Set<string>();
  return async function tick(): Promise<void> {
    const at = (deps.now ?? (() => new Date()))();
    const date = today(at);
    const now = minutesOf(clock.format(at));
    for (const t of await deps.todayTodos(date)) {
      if (t.done || !t.start_time) continue;
      const late = now - minutesOf(t.start_time);
      // Keyed by time too, so moving a todo later announces it again.
      const key = `${date} ${t.start_time} ${t.id}`;
      if (late < 0 || late > LATE_MINUTES || sent.has(key)) continue;
      sent.add(key);
      deps.notify(t.title, `${t.start_time}${t.description ? ` · ${t.description.slice(0, 120)}` : ""}`);
    }
  };
}
