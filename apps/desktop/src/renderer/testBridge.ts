import type { Category, Series, Todo } from "@todo/core";
import { vi } from "vitest";
import type { Bridge, DesktopEvent } from "../shared/api.ts";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";

// A signed-in fake `window.todo` holding rows in memory, for UI tests.

let n = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const sync = { version: 1, field_versions: {}, seq: 1, deleted_at: null };

export function todo(over: Partial<Todo>): Todo {
  const id = nextId();
  return {
    id,
    ...sync,
    title: `todo ${id.slice(-4)}`,
    description: null,
    start_time: null,
    duration_min: null,
    category_id: null,
    overdue_behavior: "move_forward",
    date: "2026-12-01",
    sort_key: "a0",
    done: false,
    series_id: null,
    series_date: null,
    overridden_fields: [],
    deleted_by: null,
    ...over,
  };
}

export function category(over: Partial<Category>): Category {
  return { id: nextId(), ...sync, name: "Category", color: "#2f6fde", ...over };
}

export function series(over: Partial<Series>): Series {
  return {
    id: nextId(),
    ...sync,
    title: "Series",
    description: null,
    start_time: null,
    duration_min: null,
    category_id: null,
    overdue_behavior: "stay",
    rule_type: "daily",
    weekdays: [],
    monthly_ordinal: null,
    anchor_week: null,
    start_date: "2026-12-01",
    generated_until: null,
    ...over,
  };
}

export const WORK = category({ id: "c1", name: "Work", color: "#2f6fde" });

export function fakeBridge(todos: Todo[], opts: { categories?: Category[]; series?: Series[]; settings?: Partial<Settings> } = {}) {
  const listeners = new Set<(e: DesktopEvent) => void>();
  const changed = () => listeners.forEach((l) => l({ kind: "changed", source: "local" }));
  const categories = (opts.categories ?? [WORK]).map((c) => ({ ...c }));
  const allSeries = (opts.series ?? []).map((s) => ({ ...s }));
  let settings: Settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const inFilter = (t: Todo, categoryId?: string) => categoryId === undefined || t.category_id === categoryId;
  const bridge = {
    session: vi.fn(async () => ({ signedIn: true as const, serverUrl: "https://todo.example.com", email: "me@example.com" })),
    todosBetween: vi.fn(async (from: string, to: string, categoryId?: string) =>
      todos.filter((t) => t.date !== null && t.date >= from && t.date <= to && inFilter(t, categoryId)),
    ),
    backlog: vi.fn(async (categoryId?: string) => todos.filter((t) => t.date === null && inFilter(t, categoryId))),
    categories: vi.fn(async () => [...categories].sort((a, b) => a.name.localeCompare(b.name))),
    series: vi.fn(async () => [...allSeries]),
    createTodo: vi.fn(async () => "new-id"),
    editTodo: vi.fn(async () => changed()),
    moveTodo: vi.fn(async () => changed()),
    toggleDone: vi.fn(async (id: string) => {
      const t = todos.find((x) => x.id === id)!;
      t.done = !t.done;
      changed();
    }),
    deleteTodo: vi.fn(async () => changed()),
    createCategory: vi.fn(async (fields: { name: string; color: string }) => {
      const c = category(fields);
      categories.push(c);
      changed();
      return c.id;
    }),
    editCategory: vi.fn(async (id: string, fields: Partial<Category>) => {
      Object.assign(categories.find((c) => c.id === id)!, fields);
      changed();
    }),
    deleteCategory: vi.fn(async (id: string) => {
      categories.splice(categories.findIndex((c) => c.id === id), 1);
      for (const t of todos) if (t.category_id === id) t.category_id = null;
      changed();
    }),
    createSeries: vi.fn(async () => {
      changed();
      return "new-series";
    }),
    editSeries: vi.fn(async () => changed()),
    deleteSeries: vi.fn(async (id: string) => {
      allSeries.splice(allSeries.findIndex((s) => s.id === id), 1);
      changed();
    }),
    loadSettings: vi.fn(async () => settings),
    saveSettings: vi.fn(async (s: Settings) => {
      settings = s;
    }),
    onEvent: (l: (e: DesktopEvent) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as Partial<Bridge> as Bridge;
  return bridge;
}
