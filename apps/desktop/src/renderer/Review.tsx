import { useState, type CSSProperties } from "react";
import { addDays, weekStart, type Category, type LocalDate, type Todo } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { useEscape } from "./useEscape.ts";
import { durationLabel, labelOf } from "./format.ts";
import { kindOf } from "./TodoItem.tsx";

// The week at a glance: what got done, what is still open, and where the time went.

export function summarize(todos: Todo[], categories: Category[], days: LocalDate[]) {
  const real = todos.filter((t) => kindOf(t.title) === "todo");
  const done = real.filter((t) => t.done);
  const byCategory = [...categories, null]
    .map((c) => {
      const mine = real.filter((t) => (c ? t.category_id === c.id : !categories.some((x) => x.id === t.category_id)));
      return { name: c?.name ?? "No category", color: c?.color ?? null, total: mine.length, done: mine.filter((t) => t.done).length };
    })
    .filter((c) => c.total > 0);
  return {
    total: real.length,
    done: done.length,
    minutesDone: done.reduce((sum, t) => sum + (t.duration_min ?? 0), 0),
    perDay: days.map((date) => ({ date, total: real.filter((t) => t.date === date).length, done: done.filter((t) => t.date === date).length })),
    byCategory,
    finished: done,
    open: real.filter((t) => !t.done),
  };
}

export function summaryText(s: ReturnType<typeof summarize>, from: LocalDate): string {
  const list = (todos: Todo[]) => todos.map((t) => `- ${t.title} (${labelOf(t.date!)})`).join("\n") || "- Nothing";
  return `# Week of ${labelOf(from)}\n\n${s.done} of ${s.total} done\n\n## Done\n${list(s.finished)}\n\n## Still open\n${list(s.open)}\n`;
}

export function Review({ anchor, onClose }: { anchor: LocalDate; onClose: () => void }) {
  const api = useApi();
  const [from, setFrom] = useState(() => weekStart(anchor));
  const [copied, setCopied] = useState(false);
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const todos = useLiveQuery((a) => a.todosBetween(from, days[6]!), [from]) ?? [];
  const categories = useLiveQuery((a) => a.categories(), []) ?? [];
  const s = summarize(todos, categories, days);
  const most = Math.max(1, ...s.perDay.map((d) => d.total));
  useEscape(onClose);
  const move = (by: number) => {
    setFrom(addDays(from, by * 7));
    setCopied(false);
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="editor review" role="dialog" aria-modal="true" aria-label="Week review">
        <h2>Week of {labelOf(from)}</h2>
        <p className="big">
          <strong>{s.done}</strong> of {s.total} done
          {s.minutesDone > 0 && <span className="muted"> · {durationLabel(s.minutesDone)}</span>}
        </p>
        <div className="bars" role="img" aria-label={s.perDay.map((d) => `${labelOf(d.date)}: ${d.done} of ${d.total}`).join(", ")}>
          {s.perDay.map((d) => (
            <div key={d.date}>
              <span className="bar" style={{ "--total": d.total / most, "--done": d.total ? d.done / d.total : 0 } as CSSProperties} />
              <span className="muted">{labelOf(d.date).slice(0, 3)}</span>
            </div>
          ))}
        </div>
        {s.byCategory.length > 0 && (
          <ul>
            {s.byCategory.map((c) => (
              <li key={c.name} className="review-row">
                <span className="dot" style={c.color ? { background: c.color } : undefined} />
                <span className="grow">{c.name}</span>
                <span className="muted">
                  {c.done}/{c.total}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="actions">
          <button type="button" aria-label="Previous week" title="Previous week" onClick={() => move(-1)}>
            ←
          </button>
          <button type="button" aria-label="Next week" title="Next week" onClick={() => move(1)}>
            →
          </button>
          <span className="spacer" />
          <button type="button" onClick={() => void api.copyText(summaryText(s, from)).then(() => setCopied(true))}>
            {copied ? "Copied" : "Copy summary"}
          </button>
          <button type="button" className="primary" onClick={onClose} autoFocus>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
