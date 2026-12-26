import { useEffect, useState } from "react";
import type { Todo } from "@todo/core";
import { useApi } from "./hooks.ts";

// A quiet countdown for one todo, in the corner. It uses the todo's duration, or 25 minutes.

const DEFAULT_MINUTES = 25;

export function FocusTimer({ todo, onDone, onClose }: { todo: Todo; onDone: () => void; onClose: () => void }) {
  const api = useApi();
  const length = (todo.duration_min ?? DEFAULT_MINUTES) * 60_000;
  // Counting against the clock keeps time right while the window is hidden or asleep.
  const [endsAt, setEndsAt] = useState<number | null>(() => Date.now() + length);
  const [paused, setPaused] = useState(length);
  const [, setTick] = useState(0);
  const left = endsAt === null ? paused : Math.max(0, endsAt - Date.now());
  const over = left === 0;
  const seconds = Math.ceil(left / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  useEffect(() => {
    if (endsAt === null || over) return;
    const timer = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [endsAt, over]);

  useEffect(() => {
    if (over) void api.notify("Time's up", todo.title);
  }, [over, api, todo.title]);

  // Shows in the taskbar while you work elsewhere.
  useEffect(() => {
    document.title = `${over ? "Time's up" : clock} · Todo`;
    return () => void (document.title = "Todo");
  }, [clock, over]);

  function pause() {
    if (endsAt === null) return setEndsAt(Date.now() + paused);
    setPaused(left);
    setEndsAt(null);
  }

  return (
    <aside className={`focus-timer${over ? " over" : ""}`} aria-label="Focus timer">
      <span className="clock">{over ? "Time's up" : clock}</span>
      <span className="what">{todo.title}</span>
      {!over && (
        <button type="button" className="quiet" onClick={pause}>
          {endsAt === null ? "Resume" : "Pause"}
        </button>
      )}
      <button type="button" className="quiet" onClick={onDone}>
        Mark done
      </button>
      <button type="button" className="quiet" aria-label="Stop the timer" onClick={onClose}>
        ✕
      </button>
    </aside>
  );
}
