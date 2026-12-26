import { useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type FormEvent, type MouseEvent } from "react";
import { useDroppable } from "@dnd-kit/core";
import type { LocalDate, Todo } from "@todo/core";
import { useLiveQuery } from "./hooks.ts";
import { useSettings } from "./settings.ts";
import { usePlanner } from "./context.ts";
import { durationLabel, labelOf } from "./format.ts";
import { parseQuickAdd, splitLines } from "./quickAdd.ts";
import { shown, type DropTarget } from "./planner.ts";
import { TodoItem, kindOf } from "./TodoItem.tsx";
import { Icon } from "./Icon.tsx";

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The timed todo going on now, or else the next one coming up. */
function upNext(todos: Todo[], time: string): { id: string; state: "now" | "next" } | null {
  const now = minutesOf(time);
  const timed = todos.filter((t) => !t.done && t.start_time);
  const current = timed.filter((t) => minutesOf(t.start_time!) <= now && now < minutesOf(t.start_time!) + (t.duration_min ?? 30)).at(-1);
  if (current) return { id: current.id, state: "now" };
  const next = timed.find((t) => minutesOf(t.start_time!) > now);
  return next ? { id: next.id, state: "next" } : null;
}

/** Clicking the empty part of a column starts a new todo there. */
function focusInput(e: MouseEvent<HTMLElement>) {
  const target = e.target as HTMLElement;
  if (target === e.currentTarget || target.classList.contains("lines")) e.currentTarget.querySelector<HTMLInputElement>(".add-todo input")?.focus();
}

export function DayColumn({ date, todos, when, hideDone }: { date: LocalDate; todos: Todo[]; hideDone: boolean; when: "past" | "today" | "future" }) {
  const { setNodeRef, isOver } = useDroppable({ id: `day:${date}`, data: { date, before: null } satisfies DropTarget });
  const { time, openDay, openDayMenu } = usePlanner();
  const real = todos.filter((t) => kindOf(t.title) === "todo");
  const done = real.filter((t) => t.done).length;
  const planned = real.filter((t) => !t.done).reduce((sum, t) => sum + (t.duration_min ?? 0), 0);
  const mark = when === "today" ? upNext(todos, time) : null;
  const allDone = when === "today" && real.length > 0 && done === real.length;
  return (
    <section ref={setNodeRef} className={`day ${when}${isOver ? " over" : ""}`} aria-label={labelOf(date)} onClick={focusInput}>
      <h2
        style={{ "--progress": real.length ? done / real.length : 0 } as CSSProperties}
        title={real.length ? `${done} of ${real.length} done. Click to open the day, right-click for more.` : "Click to open the day, right-click for more."}
        onClick={() => openDay(date)}
        onContextMenu={(e) => {
          e.preventDefault();
          openDayMenu(date, e.clientX, e.clientY);
        }}
      >
        <span className="weekday">{labelOf(date).slice(0, 3)}</span>
        <span className="date">
          {labelOf(date).slice(5)}
          {planned > 0 && <span className="planned"> · {durationLabel(planned)}</span>}
        </span>
      </h2>
      <TodoList todos={shown(todos, hideDone)} date={date} mark={mark} />
      <AddTodo date={date} />
      {allDone && <p className="all-done">All done for today ✓</p>}
      <div className="lines" aria-hidden="true" />
    </section>
  );
}

export function Backlog({ todos, hideDone }: { todos: Todo[]; hideDone: boolean }) {
  const { settings, update } = useSettings();
  const open = settings.backlogOpen;
  const setOpen = (backlogOpen: boolean) => update({ backlogOpen });
  const { setNodeRef, isOver } = useDroppable({ id: "backlog", data: { date: null, before: null } satisfies DropTarget });
  return (
    <section ref={setNodeRef} className={`backlog${open ? "" : " collapsed"}${isOver ? " over" : ""}`} aria-label="Backlog">
      <h2>
        <button type="button" className="backlog-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon className="chevron" d="M3.5 6 8 10.5 12.5 6" />
          Backlog <span className="count">{shown(todos, hideDone).length || ""}</span>
        </button>
      </h2>
      {open && (
        <div className="backlog-body">
          <TodoList todos={shown(todos, hideDone)} date={null} />
          <AddTodo date={null} />
        </div>
      )}
    </section>
  );
}

function TodoList({ todos, date, mark }: { todos: Todo[]; date: LocalDate | null; mark?: { id: string; state: "now" | "next" } | null }) {
  return (
    <ul className="todos">
      {todos.map((t) => (
        <TodoItem key={t.id} todo={t} date={date} state={mark?.id === t.id ? mark.state : undefined} />
      ))}
    </ul>
  );
}

/** What the quick-add marks in `text` will set, shown while typing. */
export function QuickHint({ text }: { text: string }) {
  const { today } = usePlanner();
  return <Hint text={text} today={today} />;
}

export function Hint({ text, today }: { text: string; today: LocalDate }) {
  const loaded = useLiveQuery((a) => a.categories(), []);
  const categories = useMemo(() => loaded ?? [], [loaded]);
  const q = parseQuickAdd(text, categories, today);
  const parts = [
    q.date !== undefined && (q.date === null ? "Backlog" : labelOf(q.date)),
    q.start_time,
    q.duration_min && durationLabel(q.duration_min),
    q.category_id && categories.find((c) => c.id === q.category_id)?.name,
  ].filter(Boolean);
  return parts.length ? <p className="quick-hint">→ {parts.join(" · ")}</p> : null;
}

/** Inline input at the bottom of a column; Enter adds at the end of its manual order. */
function AddTodo({ date }: { date: LocalDate | null }) {
  const { add } = usePlanner();
  const [title, setTitle] = useState("");
  const input = useRef<HTMLInputElement>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    const text = title.trim();
    if (!text) return;
    setTitle("");
    add([text], date);
  }
  // Pasting a list makes one todo per line.
  function paste(e: ClipboardEvent<HTMLInputElement>) {
    const lines = splitLines(e.clipboardData.getData("text"));
    if (lines.length < 2 || title.trim()) return;
    e.preventDefault();
    add(lines, date);
  }
  return (
    <form className="add-todo" onSubmit={submit}>
      <input
        ref={input}
        aria-label="New todo"
        placeholder="+"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onPaste={paste}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          setTitle("");
          input.current?.blur();
        }}
      />
      {title && <QuickHint text={title} />}
    </form>
  );
}
