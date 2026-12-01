import { createContext, useCallback, useContext, useState, type FormEvent } from "react";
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
import { today, type LocalDate, type Todo } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { chunkDays, endKey, orderBacklog, orderDay, planDrop, stepChunk, type DropTarget, type View } from "./planner.ts";
import { TodoEditor } from "./TodoEditor.tsx";

// Week / Workweek / Day views: day columns side by side, the collapsible backlog below,
// and drag and drop between them. Ordering and drop placement live in planner.ts.

/** Opens the editor for a todo. */
const EditContext = createContext<(todo: Todo) => void>(() => {});

const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const labelOf = (date: LocalDate) => dayLabel.format(new Date(`${date}T00:00:00Z`));

const VIEWS: { view: View; label: string }[] = [
  { view: "week", label: "Week" },
  { view: "workweek", label: "Workweek" },
  { view: "day", label: "Day" },
];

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
  const [view, setView] = useState<View>("week");
  const [anchor, setAnchor] = useState(() => today(new Date()));
  const days = chunkDays(view, anchor);
  const from = days[0]!;
  const to = days[days.length - 1]!;
  const todos = useLiveQuery((a) => a.todosBetween(from, to), [from, to]) ?? [];
  const backlog = orderBacklog(useLiveQuery((a) => a.backlog(), []) ?? []);
  const unit = view === "day" ? "day" : "week";
  const now = today(new Date());

  const [editing, setEditing] = useState<Todo | null>(null);
  const closeEditor = useCallback(() => setEditing(null), []);
  const [dragging, setDragging] = useState<Todo | null>(null);
  // A small move threshold keeps plain clicks (toggle done) working.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const columnOf = (date: LocalDate | null) => (date === null ? backlog : todos.filter((t) => t.date === date));

  function switchView(next: View) {
    // Entering the day view shows today when it is on screen, else the first day shown.
    if (next === "day") setAnchor(days.includes(now) ? now : from);
    setView(next);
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
    const move = planDrop(moving, target, columnOf(target.date));
    if (move) void api.moveTodo(moving.id, move);
  }

  return (
    <EditContext.Provider value={setEditing}>
      <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
        <div className="planner">
          <nav className="toolbar" aria-label="Navigation">
            <div className="nav-arrows">
              <button type="button" className="arrow" aria-label={`Previous ${unit}`} onClick={() => setAnchor(stepChunk(view, anchor, -1))}>
                â€¹
              </button>
              <button type="button" className="arrow" aria-label={`Next ${unit}`} onClick={() => setAnchor(stepChunk(view, anchor, 1))}>
                â€º
              </button>
            </div>
            <span className="range">{from === to ? labelOf(from) : `${labelOf(from)} â€“ ${labelOf(to)}`}</span>
            <div className="views" role="group" aria-label="View">
              {VIEWS.map((v) => (
                <button key={v.view} type="button" aria-pressed={view === v.view} onClick={() => switchView(v.view)}>
                  {v.label}
                </button>
              ))}
            </div>
          </nav>
          <div className={`days cols-${days.length}`}>
            {days.map((date) => (
              <DayColumn key={date} date={date} todos={orderDay(columnOf(date))} when={date < now ? "past" : date === now ? "today" : "future"} />
            ))}
          </div>
          <Backlog todos={backlog} />
        </div>
        <DragOverlay dropAnimation={null}>{dragging && <div className="todo drag-overlay">{dragging.title}</div>}</DragOverlay>
        {editing && <TodoEditor key={editing.id} todo={editing} onClose={closeEditor} />}
      </DndContext>
    </EditContext.Provider>
  );
}

function DayColumn({ date, todos, when }: { date: LocalDate; todos: Todo[]; when: "past" | "today" | "future" }) {
  const { setNodeRef, isOver } = useDroppable({ id: `day:${date}`, data: { date, before: null } satisfies DropTarget });
  return (
    <section ref={setNodeRef} className={`day ${when}${isOver ? " over" : ""}`} aria-label={labelOf(date)}>
      <h2>
        <span className="weekday">{labelOf(date).slice(0, 3)}</span>
        <span className="date">{labelOf(date).slice(5)}</span>
      </h2>
      <TodoList todos={todos} date={date} />
      <AddTodo date={date} column={todos} />
    </section>
  );
}

function Backlog({ todos }: { todos: Todo[] }) {
  const [open, setOpen] = useState(true);
  const { setNodeRef, isOver } = useDroppable({ id: "backlog", data: { date: null, before: null } satisfies DropTarget });
  return (
    <section ref={setNodeRef} className={`backlog${open ? "" : " collapsed"}${isOver ? " over" : ""}`} aria-label="Backlog">
      <h2>
        <button type="button" className="backlog-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="chevron" aria-hidden="true">
            {open ? "â–¾" : "â–¸"}
          </span>
          Backlog <span className="count">{todos.length || ""}</span>
        </button>
      </h2>
      {open && (
        <div className="backlog-body">
          <TodoList todos={todos} date={null} />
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
  const classes = ["todo", todo.done && "done", drag.isDragging && "dragging", drop.isOver && manual && !drag.isDragging && "drop-above"];

  return (
    <li ref={ref} className={classes.filter(Boolean).join(" ")} data-title={todo.title} {...drag.listeners}>
      <button type="button" className="todo-title" aria-pressed={todo.done} onClick={() => void api.toggleDone(todo.id)}>
        {todo.start_time && date !== null && <time>{todo.start_time} </time>}
        {todo.title}
      </button>
      <button type="button" className="todo-edit" aria-label={`Edit ${todo.title}`} onClick={() => edit(todo)}>
        â‹¯
      </button>
    </li>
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
