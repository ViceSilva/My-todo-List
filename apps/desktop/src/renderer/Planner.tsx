import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { addDays, today, type LocalDate, type Todo } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { useSettings } from "./settings.ts";
import { chunkDays, endKey, orderBacklog, orderDay, planDrop, shown, stepChunk, type DropTarget, type View } from "./planner.ts";
import { isTextField, shortcutFor, type ShortcutAction } from "./shortcuts.ts";
import { ShortcutsHelp } from "./ShortcutsHelp.tsx";
import { CategoryManager } from "./CategoryManager.tsx";
import { SeriesManager } from "./SeriesEditor.tsx";
import { TodoEditor } from "./TodoEditor.tsx";

// Week / Workweek / Day views: day columns side by side, the collapsible backlog below,
// and drag and drop between them. Ordering and drop placement live in planner.ts.

/** Opens the editor for a todo. */
const EditContext = createContext<(todo: Todo) => void>(() => {});
/** Category id -> color, for the color mark on each todo. */
const ColorContext = createContext<Map<string, string>>(new Map());

const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const labelOf = (date: LocalDate) => dayLabel.format(new Date(`${date}T00:00:00Z`));

const VIEWS: { view: View; label: string }[] = [
  { view: "week", label: "Week" },
  { view: "workweek", label: "Workweek" },
  { view: "day", label: "Day" },
];

type Panel = "help" | "categories" | "series";

/** Droppable ids: one per todo (drop above it) and one per column (drop at its end). */
const ON_TODO = "todo:";

/** Prefer the todo under the pointer over the column that contains it. */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const onTodo = (h: { id: string | number }) => String(h.id).startsWith(ON_TODO);
  return [...hits.filter(onTodo), ...hits.filter((h) => !onTodo(h))];
};

/** Swallows the click that can follow a drop, so a drag never also toggles done. */
function swallowNextClick() {
  const stop = (e: Event) => e.stopPropagation();
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}

export function Planner() {
  const api = useApi();
  const { settings, update } = useSettings();
  const view = settings.view;
  const anchor = settings.date ?? today(new Date());
  const setAnchor = (date: LocalDate) => update({ date });
  const days = chunkDays(view, anchor);
  const from = days[0]!;
  const to = days[days.length - 1]!;
  const categories = useLiveQuery((a) => a.categories(), []);
  // A saved filter on a category that has since been deleted shows everything.
  const filter = settings.categoryId !== null && (categories === undefined || categories.some((c) => c.id === settings.categoryId)) ? settings.categoryId : undefined;
  const todos = useLiveQuery((a) => a.todosBetween(from, to, filter), [from, to, filter]) ?? [];
  const backlog = orderBacklog(useLiveQuery((a) => a.backlog(filter), [filter]) ?? []);
  const colors = new Map((categories ?? []).map((c) => [c.id, c.color]));
  const unit = view === "day" ? "day" : "week";
  const now = today(new Date());

  const [editing, setEditing] = useState<Todo | null>(null);
  const closeEditor = useCallback(() => setEditing(null), []);
  const [dragging, setDragging] = useState<Todo | null>(null);
  const [dropError, setDropError] = useState<string | null>(null);
  // A small move threshold keeps plain clicks (toggle done) working.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const columnOf = (date: LocalDate | null) => (date === null ? backlog : todos.filter((t) => t.date === date));

  const [panel, setPanel] = useState<Panel | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const onShortcut = useRef<(a: ShortcutAction) => void>(() => {});
  onShortcut.current = (action) => {
    if (action === "help") return setPanel("help");
    if (action === "today") return setAnchor(now);
    if (action === "prev" || action === "next") return setAnchor(stepChunk(view, anchor, action === "prev" ? -1 : 1));
    setAnchor(addDays(anchor, action === "prevWeek" ? -7 : 7));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Not while typing, and not behind an open dialog (editor, help, managers).
      if (isTextField(e.target) || document.querySelector('[role="dialog"]')) return;
      const action = shortcutFor(e);
      if (!action) return;
      e.preventDefault();
      onShortcut.current(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function switchView(next: View) {
    // Entering the day view shows today when it is on screen, else the first day shown.
    update(next === "day" ? { view: next, date: days.includes(now) ? now : from } : { view: next });
  }

  function onDragStart(e: DragStartEvent) {
    setDragging((e.active.data.current as { todo: Todo }).todo);
  }

  function onDragEnd(e: DragEndEvent) {
    setDragging(null);
    swallowNextClick();
    const moving = (e.active.data.current as { todo: Todo }).todo;
    const target = e.over?.data.current as DropTarget | undefined;
    if (!target) return;
    const drop = async () => {
      const move = planDrop(moving, target, columnOf(target.date));
      if (!move) return;
      const { rekey, ...to } = move;
      // Tied neighbours get their new keys first, so the moved todo never shows out of place.
      for (const r of rekey) await api.moveTodo(r.id, { sort_key: r.sort_key });
      await api.moveTodo(moving.id, to);
    };
    drop().then(
      () => setDropError(null),
      (err: unknown) => {
        console.error("drop failed", err);
        setDropError(`Couldn't move "${moving.title}": ${err instanceof Error ? err.message : String(err)}`);
      },
    );
  }

  return (
    <EditContext.Provider value={setEditing}>
      <ColorContext.Provider value={colors}>
      <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
        <div className="planner">
          <nav className="toolbar" aria-label="Navigation">
            <div className="nav-arrows">
              <button type="button" className="arrow" aria-label={`Previous ${unit}`} onClick={() => setAnchor(stepChunk(view, anchor, -1))}>
                <Icon d="M10 3.5 5.5 8l4.5 4.5" />
              </button>
              <button type="button" className="arrow" aria-label={`Next ${unit}`} onClick={() => setAnchor(stepChunk(view, anchor, 1))}>
                <Icon d="M6 3.5 10.5 8 6 12.5" />
              </button>
            </div>
            <span className="range">{from === to ? labelOf(from) : `${labelOf(from)} – ${labelOf(to)}`}</span>
            <div className="views" role="group" aria-label="View">
              {VIEWS.map((v) => (
                <button key={v.view} type="button" aria-pressed={view === v.view} onClick={() => switchView(v.view)}>
                  {v.label}
                </button>
              ))}
            </div>
            <button type="button" className="quiet" onClick={() => setPanel("series")}>
              Series
            </button>
            <button type="button" className="quiet" onClick={() => setPanel("categories")}>
              Categories
            </button>
            <button type="button" className="quiet" aria-pressed={settings.hideDone} onClick={() => update({ hideDone: !settings.hideDone })}>
              {settings.hideDone ? "Show done" : "Hide done"}
            </button>
            <select className="filter" aria-label="Category filter" value={filter ?? ""} onChange={(e) => update({ categoryId: e.target.value || null })}>
              <option value="">All categories</option>
              {(categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button type="button" className="quiet help-button" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (Ctrl+Shift+?)" onClick={() => setPanel("help")}>
              ?
            </button>
          </nav>
          {dropError && (
            <p role="alert" className="error">
              {dropError}
            </p>
          )}
          <div className={`days cols-${days.length}`}>
            {days.map((date) => (
              <DayColumn key={date} date={date} todos={orderDay(columnOf(date))} hideDone={settings.hideDone} when={date < now ? "past" : date === now ? "today" : "future"} />
            ))}
          </div>
          <Backlog todos={backlog} hideDone={settings.hideDone} />
        </div>
        <DragOverlay dropAnimation={null}>{dragging && <div className="todo drag-overlay">{dragging.title}</div>}</DragOverlay>
        {editing && <TodoEditor key={editing.id} todo={editing} onClose={closeEditor} />}
        {panel === "help" && <ShortcutsHelp onClose={closePanel} />}
        {panel === "categories" && <CategoryManager onClose={closePanel} />}
        {panel === "series" && <SeriesManager onClose={closePanel} />}
      </DndContext>
      </ColorContext.Provider>
    </EditContext.Provider>
  );
}

function DayColumn({ date, todos, when, hideDone }: { date: LocalDate; todos: Todo[]; hideDone: boolean; when: "past" | "today" | "future" }) {
  const { setNodeRef, isOver } = useDroppable({ id: `day:${date}`, data: { date, before: null } satisfies DropTarget });
  return (
    <section ref={setNodeRef} className={`day ${when}${isOver ? " over" : ""}`} aria-label={labelOf(date)}>
      <h2>
        <span className="weekday">{labelOf(date).slice(0, 3)}</span>
        <span className="date">{labelOf(date).slice(5)}</span>
      </h2>
      <TodoList todos={shown(todos, hideDone)} date={date} />
      <AddTodo date={date} column={todos} />
    </section>
  );
}

function Backlog({ todos, hideDone }: { todos: Todo[]; hideDone: boolean }) {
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
          <AddTodo date={null} column={todos} />
        </div>
      )}
    </section>
  );
}

function TodoList({ todos, date }: { todos: Todo[]; date: LocalDate | null }) {
  return (
    <ul className="todos">
      {todos.map((t) => (
        <TodoItem key={t.id} todo={t} date={date} />
      ))}
    </ul>
  );
}

function TodoItem({ todo, date }: { todo: Todo; date: LocalDate | null }) {
  const api = useApi();
  const edit = useContext(EditContext);
  const drag = useDraggable({ id: todo.id, data: { todo } });
  const drop = useDroppable({ id: ON_TODO + todo.id, data: { date, before: todo } satisfies DropTarget });
  const ref = useCallback((el: HTMLLIElement | null) => (drag.setNodeRef(el), drop.setNodeRef(el)), [drag.setNodeRef, drop.setNodeRef]);
  // Only todos with a manual order show the "lands above this" line when hovered.
  const manual = date === null || !todo.start_time;
  const colors = useContext(ColorContext);
  const color = todo.category_id ? colors.get(todo.category_id) : undefined;
  const classes = ["todo", todo.done && "done", color && "has-cat", drag.isDragging && "dragging", drop.isOver && manual && !drag.isDragging && "drop-above"];

  return (
    <li
      ref={ref}
      className={classes.filter(Boolean).join(" ")}
      style={color ? ({ "--cat": color } as CSSProperties) : undefined}
      data-title={todo.title}
      {...drag.listeners}
    >
      <button type="button" className="todo-title" aria-pressed={todo.done} onClick={() => void api.toggleDone(todo.id)}>
        {todo.start_time && date !== null && <time>{todo.start_time} </time>}
        {todo.title}
      </button>
      <button type="button" className="todo-edit" aria-label={`Edit ${todo.title}`} onClick={() => edit(todo)}>
        <Icon d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth={2.4} />
      </button>
    </li>
  );
}

/** A 16px stroked icon; decorative, so the button around it carries the name. */
function Icon({ d, className, strokeWidth }: { d: string; className?: string; strokeWidth?: number }) {
  return (
    <svg className={className ? `icon ${className}` : "icon"} viewBox="0 0 16 16" strokeWidth={strokeWidth} aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}

/** Inline input at the bottom of a column; Enter adds at the end of its manual order. */
function AddTodo({ date, column }: { date: LocalDate | null; column: Todo[] }) {
  const api = useApi();
  const [title, setTitle] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    const text = title.trim();
    if (!text) return;
    setTitle("");
    void api.createTodo({ title: text, date, sort_key: endKey(column, date !== null) });
  }
  return (
    <form className="add-todo" onSubmit={submit}>
      <input aria-label="New todo" placeholder="+" value={title} onChange={(e) => setTitle(e.target.value)} />
    </form>
  );
}
