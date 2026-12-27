import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { addDays, keyAfter, weekStart, type LocalDate, type Todo } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { useSettings } from "./settings.ts";
import { useClock } from "./clock.ts";
import { PlannerContext, type PlannerActions } from "./context.ts";
import { createHistory, type Move, type NewTodo, type Report } from "./history.ts";
import { ON_TODO, chunkDays, endKey, orderBacklog, orderDay, planDrop, shown, stepChunk, type DropTarget, type View } from "./planner.ts";
import { isTextField, shortcutFor, type ShortcutAction } from "./shortcuts.ts";
import { parseQuickAdd } from "./quickAdd.ts";
import { labelOf } from "./format.ts";
import { Backlog, DayColumn } from "./Columns.tsx";
import { kindOf } from "./TodoItem.tsx";
import { Icon } from "./Icon.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";
import { Palette, type Command } from "./Palette.tsx";
import { Calendar } from "./Calendar.tsx";
import { Review } from "./Review.tsx";
import { FocusTimer } from "./FocusTimer.tsx";
import { Toast } from "./Toast.tsx";
import { ViewBar, ViewEditor } from "./Views.tsx";
import type { SavedView } from "../shared/settings.ts";
import { ShortcutsHelp } from "./ShortcutsHelp.tsx";
import { CategoryManager } from "./CategoryManager.tsx";
import { SeriesEditor, SeriesManager } from "./SeriesEditor.tsx";
import { TodoEditor } from "./TodoEditor.tsx";

// Week / Workweek / Day views: day columns side by side, the collapsible backlog below,
// and drag and drop between them. Ordering and drop placement live in planner.ts.

const VIEWS: { view: View; label: string }[] = [
  { view: "week", label: "Week" },
  { view: "workweek", label: "Workweek" },
  { view: "day", label: "Day" },
];

type Panel = "help" | "categories" | "series" | "new-series" | "palette" | "calendar" | "review";
type OpenMenu = { x: number; y: number } & ({ todo: Todo } | { date: LocalDate });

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

export function Planner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const api = useApi();
  const { settings, update } = useSettings();
  const { today: now, time } = useClock();
  const view = settings.view;
  const anchor = settings.date ?? now;
  const days = chunkDays(view, anchor);
  const from = days[0]!;
  const to = days[days.length - 1]!;
  // The chunk holding today is remembered as "today", so it doesn't go stale by next week.
  const setAnchor = (date: LocalDate) => update({ date: chunkDays(view, date).includes(now) && (view !== "day" || date === now) ? null : date });
  const categories = useLiveQuery((a) => a.categories(), []);
  // The picked view; one that no longer exists shows everything.
  const picked = settings.views.find((v) => v.id === settings.viewId);
  const inView = (t: { category_id?: string | null }) => !picked || (t.category_id ? picked.categoryIds.includes(t.category_id) : picked.uncategorized);
  const todos = (useLiveQuery((a) => a.todosBetween(from, to), [from, to]) ?? []).filter(inView);
  const backlog = orderBacklog((useLiveQuery((a) => a.backlog(), []) ?? []).filter(inView));
  const colors = new Map((categories ?? []).map((c) => [c.id, c.color]));
  const unit = view === "day" ? "day" : "week";

  const [report, setReport] = useState<Report | null>(null);
  const history = useMemo(() => createHistory(api, setReport), [api]);
  const [editing, setEditing] = useState<Todo | null>(null);
  const closeEditor = useCallback(() => setEditing(null), []);
  const [dragging, setDragging] = useState<Todo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [viewDraft, setViewDraft] = useState<SavedView | "new" | null>(null);
  const closeViewDraft = useCallback(() => setViewDraft(null), []);
  const [focused, setFocused] = useState<Todo | null>(null);
  const stopFocus = useCallback(() => setFocused(null), []);
  // A small move threshold keeps plain clicks (toggle done) working.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  // Keyboard focus follows a todo through moves and re-orders. The row can be rebuilt
  // a few renders after the keypress, so this holds on until the next input.
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id) return;
    const button = document.querySelector<HTMLElement>(`li[data-id="${id}"] .todo-title`);
    if (!button || button === document.activeElement) return;
    if (document.querySelector('[role="dialog"], [role="menu"]') || isTextField(document.activeElement)) return;
    button.focus();
    button.scrollIntoView?.({ block: "nearest" });
  });
  useEffect(() => {
    const release = () => (refocus.current = null);
    window.addEventListener("keydown", release, true);
    window.addEventListener("pointerdown", release, true);
    return () => {
      window.removeEventListener("keydown", release, true);
      window.removeEventListener("pointerdown", release, true);
    };
  }, []);

  const failed = (what: string) => (err: unknown) => {
    console.error(what, err);
    setProblem(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  };
  const run = (what: string, work: Promise<unknown>) => void work.then(() => setProblem(null), failed(what));

  const columnOf = (date: LocalDate | null) => (date === null ? backlog : todos.filter((t) => t.date === date));
  /** The whole column, including what the view hides, so new sort keys land at its true end. */
  const fullColumn = (date: LocalDate | null) => (date === null ? api.backlog() : api.todosBetween(date, date));

  // One at a time, so two quick additions never compute the same sort key.
  const adding = useRef<Promise<unknown>>(Promise.resolve());
  function add(texts: string[], date: LocalDate | null) {
    const work = adding.current.then(async () => {
      const keys = new Map<LocalDate | null, string>();
      const list: NewTodo[] = [];
      for (const text of texts) {
        const q = parseQuickAdd(text, categories ?? [], now);
        const target = q.date === undefined ? date : q.date;
        const last = keys.get(target);
        const sort_key = last === undefined ? endKey(await fullColumn(target), target !== null) : keyAfter(last);
        keys.set(target, sort_key);
        // In a view without uncategorized todos a new one takes the first category, or it would vanish.
        const category_id = q.category_id ?? (picked?.uncategorized ? undefined : picked?.categoryIds.find((id) => categories?.some((c) => c.id === id)));
        list.push({ ...q, date: target, sort_key, ...(category_id !== undefined ? { category_id } : {}) });
      }
      const elsewhere = list.length === 1 && list[0]!.date !== date ? list[0]!.date : undefined;
      const hidden = list.length === 1 && !inView(list[0]!);
      const where = elsewhere === undefined ? "" : ` to ${elsewhere === null ? "the backlog" : labelOf(elsewhere!)}`;
      await history.create(list, hidden ? `Added${where}, outside this view` : where ? `Added${where}` : undefined);
    });
    adding.current = work.catch(() => {});
    run("Couldn't add the todo", work);
  }

  /** Moves todos to the end of another day or the backlog. */
  function send(list: Todo[], date: LocalDate | null) {
    const moving = list.filter((t) => t.date !== date);
    if (moving.length === 0) return;
    const where = date === null ? "the backlog" : date === now ? "today" : labelOf(date);
    run(
      "Couldn't move",
      (async () => {
        let key = endKey(await fullColumn(date), date !== null);
        const moves: Move[] = moving.map((todo, i) => ({ todo, to: { date, sort_key: i === 0 ? key : (key = keyAfter(key)) } }));
        await history.move(moves, moving.length === 1 ? `Moved “${moving[0]!.title}” to ${where}` : `Moved ${moving.length} todos to ${where}`);
      })(),
    );
  }

  function duplicate(todo: Todo) {
    run(
      "Couldn't duplicate",
      (async () => {
        const { title, description, start_time, duration_min, category_id, overdue_behavior, date } = todo;
        const sort_key = endKey(await fullColumn(date), date !== null);
        await history.create([{ title, description, start_time, duration_min, category_id, overdue_behavior, date, sort_key }], `Duplicated “${title}”`);
      })(),
    );
  }

  const openDay = (date: LocalDate) => update({ view: "day", date: date === now ? null : date });

  function goTo(todo: Todo) {
    refocus.current = todo.id;
    if (todo.done && settings.hideDone) update({ hideDone: false });
    const viewId = inView(todo) ? settings.viewId : null;
    if (todo.date === null) update({ backlogOpen: true, viewId });
    else update({ date: todo.date, viewId, ...(view === "workweek" && !chunkDays(view, todo.date).includes(todo.date) ? { view: "week" as const } : {}) });
  }

  function switchView(next: View) {
    // Entering the day view shows today when it is on screen, else the first day shown.
    update(next === "day" ? { view: next, date: days.includes(now) ? null : from } : { view: next });
  }

  function focusNewTodo() {
    const todayColumn = document.querySelector(".day.today") ?? document.querySelector(".day");
    todayColumn?.querySelector<HTMLInputElement>(".add-todo input")?.focus();
  }

  const onShortcut = (action: ShortcutAction) => {
    if (action === "help") return setPanel("help");
    if (action === "today") return setAnchor(now);
    if (action === "prev" || action === "next") return setAnchor(stepChunk(view, anchor, action === "prev" ? -1 : 1));
    setAnchor(addDays(anchor, action === "prevWeek" ? -7 : 7));
  };

  /** The todo that has the keyboard focus, if any. */
  function selected(): Todo | null {
    const id = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("li[data-id]")?.dataset["id"];
    return id ? (todos.find((t) => t.id === id) ?? backlog.find((t) => t.id === id) ?? null) : null;
  }

  /** Arrow keys: up and down through a column, left and right between columns. */
  function walk(dx: number, dy: number) {
    const columns = [...document.querySelectorAll<HTMLElement>(".planner .day, .planner .backlog")];
    // Section headers and dividers are stepped over.
    const itemsOf = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("li[data-id]:not(.heading):not(.divider) .todo-title")];
    const at = document.activeElement as HTMLElement | null;
    const column = columns.findIndex((c) => at !== null && c.contains(at));
    const row = column === -1 ? -1 : itemsOf(columns[column]!).indexOf(at!);
    if (row === -1) {
      const home = columns.find((c) => c.classList.contains("today") && itemsOf(c).length) ?? columns.find((c) => itemsOf(c).length);
      return home && itemsOf(home)[0]!.focus();
    }
    const items = itemsOf(columns[column]!);
    if (dy) {
      const next = items[row + dy];
      if (next) return next.focus();
      // Off the bottom of a day lands in the backlog, and back.
      const last = columns.length - 1;
      const other = dy > 0 && column < last ? columns[last] : dy < 0 && column === last ? columns.find((c) => itemsOf(c).length) : undefined;
      return other && itemsOf(other)[dy > 0 ? 0 : itemsOf(other).length - 1]?.focus();
    }
    for (let c = column + dx; c >= 0 && c < columns.length; c += dx) {
      const there = itemsOf(columns[c]!);
      if (there.length) return there[Math.min(row, there.length - 1)]!.focus();
    }
  }

  /** Shift+arrows: carry the todo to the next day, or up and down its column. */
  function carry(todo: Todo, dx: number, dy: number) {
    refocus.current = todo.id;
    if (dx) {
      if (todo.date === null) return;
      const date = addDays(todo.date, dx);
      if (!chunkDays(view, anchor).includes(date)) setAnchor(date);
      return send([todo], date);
    }
    const column = columnOf(todo.date);
    const order = orderBacklog(todo.date === null ? column : column.filter((t) => !t.start_time));
    const i = order.findIndex((t) => t.id === todo.id);
    if (i === -1 || i + dy < 0 || i + dy >= order.length) return;
    const before = dy < 0 ? order[i - 1]! : (order[i + 2] ?? null);
    const move = planDrop(todo, { date: todo.date, before }, column);
    if (!move) return;
    const { rekey, ...target } = move;
    run("Couldn't move", history.move([{ todo, to: target }], `Reordered “${todo.title}”`, rekey, false));
  }

  function removeSelected(todo: Todo) {
    const items = [...document.querySelectorAll<HTMLElement>("li[data-id]")];
    const i = items.findIndex((li) => li.dataset["id"] === todo.id);
    refocus.current = (items[i + 1] ?? items[i - 1])?.dataset["id"] ?? null;
    run("Couldn't delete", history.remove([todo]));
  }

  function toggleSelected(todo: Todo) {
    refocus.current = todo.id;
    run("Couldn't save", history.toggle(todo));
  }

  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    // Not behind an open dialog or menu.
    if (document.querySelector('[role="dialog"], [role="menu"]')) return;
    const key = e.key.toLowerCase();
    const command = e.ctrlKey || e.metaKey;
    // Search works from anywhere, a text field included.
    if (command && !e.altKey && (key === "k" || (e.shiftKey && key === "f"))) {
      e.preventDefault();
      return setPanel("palette");
    }
    if (isTextField(e.target)) return;
    const action = shortcutFor(e);
    if (action) {
      e.preventDefault();
      return onShortcut(action);
    }
    // Alt+0 is everything, Alt+1..9 the views in tab order. Not with Ctrl: that is AltGr.
    if (e.altKey && !command) {
      const n = /^Digit(\d)$/.exec(e.code)?.[1];
      const next = n === "0" ? null : settings.views[Number(n) - 1]?.id;
      if (n === undefined || next === undefined) return;
      e.preventDefault();
      return update({ viewId: next });
    }
    if (e.altKey) return;
    if (command) {
      const redo = key === "y" || (key === "z" && e.shiftKey);
      if (redo || key === "z") {
        e.preventDefault();
        void (redo ? history.redo() : history.undo());
      } else if (key === ",") {
        e.preventDefault();
        onOpenSettings();
      }
      return;
    }

    const todo = selected();
    const dx = key === "arrowleft" || key === "h" ? -1 : key === "arrowright" || key === "l" ? 1 : 0;
    const dy = key === "arrowup" || key === "k" ? -1 : key === "arrowdown" || key === "j" ? 1 : 0;
    const act = (): boolean => {
      if (dx || dy) {
        if (e.shiftKey) {
          if (!todo) return false;
          carry(todo, dx, dy);
        } else walk(dx, dy);
        return true;
      }
      if (todo) {
        if (key === "enter" || key === "e" || key === "f2") return setEditing(todo), true;
        if (key === "delete" || key === "backspace") return removeSelected(todo), true;
        if (key === "x") return toggleSelected(todo), true;
        if (key === "t") return (refocus.current = todo.id), send([todo], now), true;
        if (key === "m") return (refocus.current = todo.id), send([todo], addDays(now, 1)), true;
        if (key === "b") return (refocus.current = todo.id), send([todo], null), true;
        if (key === "d") return duplicate(todo), true;
        if (key === "f") return setFocused(todo), true;
        if (key === "escape") return (document.activeElement as HTMLElement).blur(), true;
      }
      // Enter and Space on a focused button keep their usual meaning.
      if (e.target instanceof HTMLButtonElement && (key === "enter" || key === " ")) return false;
      if (key === "/") return setPanel("palette"), true;
      if (key === "n") return focusNewTodo(), true;
      if (key === "1" || key === "2" || key === "3") return switchView(VIEWS[Number(key) - 1]!.view), true;
      if (key === "g") return setPanel("calendar"), true;
      if (key === "r") return setPanel("review"), true;
      if (key === "t") return setAnchor(now), true;
      return false;
    };
    if (act()) e.preventDefault();
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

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
    if (!move) return;
    const { rekey, ...to } = move;
    const label = moving.date === to.date ? `Reordered “${moving.title}”` : `Moved “${moving.title}”`;
    // Tied neighbours get their new keys first, so the moved todo never shows out of place.
    run(`Couldn't move "${moving.title}"`, history.move([{ todo: moving, to }], label, rekey, moving.date !== to.date));
  }

  function todoMenu(todo: Todo): MenuItem[] {
    const isTodo = kindOf(todo.title) === "todo";
    const items: (MenuItem | false)[] = [
      isTodo && { label: todo.done ? "Not done" : "Done", hint: "Space", run: () => toggleSelected(todo) },
      { label: "Edit", hint: "E", run: () => setEditing(todo) },
      isTodo && !todo.done && { label: "Start focus timer", hint: "F", run: () => setFocused(todo) },
      "-",
      { label: "Move to today", hint: "T", disabled: todo.date === now, run: () => send([todo], now) },
      { label: "Move to tomorrow", hint: "M", disabled: todo.date === addDays(now, 1), run: () => send([todo], addDays(now, 1)) },
      { label: "Move to next week", run: () => send([todo], addDays(weekStart(now), 7)) },
      { label: "Move to backlog", hint: "B", disabled: todo.date === null, run: () => send([todo], null) },
      "-",
      { label: "Duplicate", hint: "D", run: () => duplicate(todo) },
      { label: "Copy text", run: () => void api.copyText(todo.title) },
      !!categories?.length && {
        custom: (
          <div className="menu-colors" role="group" aria-label="Category">
            {[{ id: null, name: "No category", color: null }, ...categories].map((c) => (
              <button
                key={c.id ?? "none"}
                type="button"
                role="menuitemradio"
                aria-checked={todo.category_id === c.id}
                aria-label={c.name}
                title={c.name}
                style={c.color ? { background: c.color } : undefined}
                onClick={() => {
                  closeMenu();
                  if (todo.category_id !== c.id) run("Couldn't save", history.edit(todo, { category_id: c.id }));
                }}
              />
            ))}
          </div>
        ),
      },
      "-",
      { label: "Delete", hint: "Del", danger: true, run: () => run("Couldn't delete", history.remove([todo])) },
    ];
    return items.filter((i): i is MenuItem => i !== false);
  }

  function dayMenu(date: LocalDate): MenuItem[] {
    const column = orderDay(columnOf(date));
    const open = column.filter((t) => !t.done && kindOf(t.title) === "todo");
    const done = column.filter((t) => t.done);
    return [
      { label: "Open this day", run: () => openDay(date) },
      { label: "Move unfinished to the next day", disabled: open.length === 0, run: () => send(open, addDays(date, 1)) },
      { label: "Move unfinished to today", disabled: open.length === 0 || date === now, run: () => send(open, now) },
      {
        label: "Copy as text",
        disabled: column.length === 0,
        run: () => void api.copyText(`${labelOf(date)}\n${column.map((t) => `- [${t.done ? "x" : " "}] ${t.start_time ? `${t.start_time} ` : ""}${t.title}`).join("\n")}`),
      },
      "-",
      { label: "Delete done todos", danger: true, disabled: done.length === 0, run: () => run("Couldn't delete", history.remove(done)) },
    ];
  }

  const commands: Command[] = [
    { label: "Go to today", hint: "Ctrl+Shift+H", run: () => setAnchor(now) },
    { label: "Go to date…", keywords: "calendar jump", hint: "G", run: () => setPanel("calendar") },
    ...VIEWS.map((v, i) => ({ label: `${v.label} layout`, hint: String(i + 1), run: () => switchView(v.view) })),
    { label: "Week review", keywords: "stats summary progress", hint: "R", run: () => setPanel("review") },
    { label: settings.hideDone ? "Show done todos" : "Hide done todos", run: () => update({ hideDone: !settings.hideDone }) },
    { label: settings.backlogOpen ? "Collapse backlog" : "Open backlog", run: () => update({ backlogOpen: !settings.backlogOpen }) },
    { label: "Undo", hint: "Ctrl+Z", run: () => void history.undo() },
    { label: "Redo", hint: "Ctrl+Shift+Z", run: () => void history.redo() },
    { label: "New series", keywords: "repeat recurring", run: () => setPanel("new-series") },
    { label: "Series", keywords: "repeat recurring", run: () => setPanel("series") },
    { label: "Categories", keywords: "colors", run: () => setPanel("categories") },
    ...(picked ? [{ label: "View: All", hint: "Alt+0", run: () => update({ viewId: null }) }] : []),
    ...settings.views.map((v, i) => ({ label: `View: ${v.name}`, hint: i < 9 ? `Alt+${i + 1}` : undefined, run: () => update({ viewId: v.id }) })),
    { label: "New view", keywords: "categories filter", run: () => setViewDraft("new") },
    { label: "Light theme", run: () => update({ theme: "light" }) },
    { label: "Dark theme", run: () => update({ theme: "dark" }) },
    { label: "System theme", run: () => update({ theme: "system" }) },
    { label: "Settings", keywords: "preferences accent reminders backup export tray", hint: "Ctrl+,", run: onOpenSettings },
    { label: "Keyboard shortcuts", keywords: "help", run: () => setPanel("help") },
  ];

  const actions: PlannerActions = {
    history,
    today: now,
    time,
    colors,
    edit: setEditing,
    openMenu: (todo, x, y) => setMenu({ todo, x, y }),
    openDayMenu: (date, x, y) => setMenu({ date, x, y }),
    openDay,
    add,
  };

  return (
    <PlannerContext.Provider value={actions}>
      <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
        <div className="planner">
          <ViewBar categories={categories ?? []} onEdit={setViewDraft} />
          <nav className="toolbar" aria-label="Navigation">
            <div className="nav-arrows">
              <button type="button" className="arrow" aria-label={`Previous ${unit}`} onClick={() => setAnchor(stepChunk(view, anchor, -1))}>
                <Icon d="M10 3.5 5.5 8l4.5 4.5" />
              </button>
              <button type="button" className="arrow" aria-label={`Next ${unit}`} onClick={() => setAnchor(stepChunk(view, anchor, 1))}>
                <Icon d="M6 3.5 10.5 8 6 12.5" />
              </button>
            </div>
            <div className="range">
              <button type="button" className="quiet range-button" title="Go to date (G)" onClick={() => setPanel("calendar")}>
                {from === to ? labelOf(from) : `${labelOf(from)} – ${labelOf(to)}`}
              </button>
              {!days.includes(now) && (
                <button type="button" className="today-button" onClick={() => setAnchor(now)}>
                  Today
                </button>
              )}
            </div>
            <button type="button" className="arrow" aria-label="Search and commands" title="Search and commands (Ctrl+K)" onClick={() => setPanel("palette")}>
              <Icon d="M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9ZM10.5 10.5 13.5 13.5" />
            </button>
            <div className="layouts" role="group" aria-label="Layout">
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
            <button type="button" className="quiet help-button" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (Ctrl+Shift+?)" onClick={() => setPanel("help")}>
              ?
            </button>
          </nav>
          {problem && (
            <p role="alert" className="error">
              {problem}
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
        {viewDraft && (
          <ViewEditor
            view={viewDraft === "new" ? null : viewDraft}
            categories={categories ?? []}
            onCategories={() => {
              setViewDraft(null);
              setPanel("categories");
            }}
            onClose={closeViewDraft}
          />
        )}
        {editing && <TodoEditor key={editing.id} todo={editing} onClose={closeEditor} />}
        {menu && "todo" in menu && <Menu x={menu.x} y={menu.y} label={menu.todo.title} items={todoMenu(menu.todo)} onClose={closeMenu} />}
        {menu && "date" in menu && <Menu x={menu.x} y={menu.y} label={labelOf(menu.date)} items={dayMenu(menu.date)} onClose={closeMenu} />}
        {panel === "help" && <ShortcutsHelp onClose={closePanel} />}
        {panel === "categories" && <CategoryManager onClose={closePanel} />}
        {panel === "series" && <SeriesManager onClose={closePanel} />}
        {panel === "new-series" && <SeriesEditor series={null} onClose={closePanel} />}
        {panel === "palette" && (
          <Palette commands={commands} today={now} onOpenTodo={goTo} onJump={setAnchor} onAdd={(text) => add([text], now)} onClose={closePanel} />
        )}
        {panel === "calendar" && (
          <Calendar
            selected={anchor}
            today={now}
            onPick={(date) => {
              setAnchor(date);
              closePanel();
            }}
            onClose={closePanel}
          />
        )}
        {panel === "review" && <Review anchor={anchor} onClose={closePanel} />}
        {focused && (
          <FocusTimer
            key={focused.id}
            todo={focused}
            onClose={stopFocus}
            onDone={() => {
              stopFocus();
              // It may have been ticked off by hand while the timer ran.
              const current = todos.find((t) => t.id === focused.id) ?? backlog.find((t) => t.id === focused.id) ?? focused;
              if (!current.done) run("Couldn't save", history.toggle(current));
            }}
          />
        )}
        <Toast report={report} onUndo={() => void history.undo()} />
      </DndContext>
    </PlannerContext.Provider>
  );
}
