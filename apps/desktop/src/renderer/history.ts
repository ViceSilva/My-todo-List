import type { Category, LocalDate, Todo } from "@todo/core";
import type { Bridge } from "../shared/api.ts";

// Every planner change goes through here, so it can be undone. The sync engine has no
// "undelete", so undoing a delete creates the todo again (under a new id, which later
// steps follow through `resolve`).

export type NewTodo = Parameters<Bridge["createTodo"]>[0];
export type TodoChanges = Parameters<Bridge["editTodo"]>[1];
export type Move = { todo: Todo; to: { date?: LocalDate | null; sort_key: string } };

export interface Entry {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

/** What just happened, for the toast. `id` changes on every report. */
export type Report = { id: number; text: string; canUndo: boolean };

const LIMIT = 100;
const quoted = (title: string) => `“${title.length > 40 ? `${title.slice(0, 39)}…` : title}”`;

export function createHistory(api: Bridge, report: (r: Report) => void) {
  const done: Entry[] = [];
  const undone: Entry[] = [];
  const renamed = new Map<string, string>();
  let reports = 0;
  let chain: Promise<unknown> = Promise.resolve();

  const resolve = (id: string): string => {
    let at = id;
    while (renamed.has(at)) at = renamed.get(at)!;
    return at;
  };
  const say = (text: string, canUndo: boolean) => report({ id: ++reports, text, canUndo });
  /** One change at a time, so a quick undo never overtakes the change it reverses. */
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = chain.then(run, run);
    chain = next.catch(() => {});
    return next;
  };

  async function record(entry: Entry, announce = false) {
    await serial(entry.redo);
    done.push(entry);
    if (done.length > LIMIT) done.shift();
    undone.length = 0;
    if (announce) say(entry.label, true);
  }

  async function step(from: Entry[], to: Entry[], dir: "undo" | "redo") {
    const entry = from.pop();
    if (!entry) return say(`Nothing to ${dir}`, false);
    try {
      await serial(entry[dir]);
      to.push(entry);
      say(`${dir === "undo" ? "Undone" : "Redone"}: ${entry.label}`, dir === "redo");
    } catch (err) {
      console.warn(`${dir} failed`, err);
      say(`Couldn't ${dir}: the todo changed or no longer exists`, false);
    }
  }

  const createOne = async (fields: NewTodo, previousId?: string) => {
    const id = await api.createTodo(fields);
    if (previousId && previousId !== id) renamed.set(previousId, id);
    return id;
  };

  const fieldsOf = (t: Todo): NewTodo => ({
    title: t.title,
    description: t.description,
    start_time: t.start_time,
    duration_min: t.duration_min,
    category_id: t.category_id,
    overdue_behavior: t.overdue_behavior,
    date: t.date,
    sort_key: t.sort_key,
    done: t.done,
  });

  return {
    undo: () => step(done, undone, "undo"),
    redo: () => step(undone, done, "redo"),

    toggle(todo: Todo) {
      const flip = () => api.toggleDone(resolve(todo.id));
      return record({ label: `${todo.done ? "Reopened" : "Done"} ${quoted(todo.title)}`, undo: flip, redo: flip });
    },

    async create(list: NewTodo[], label?: string) {
      let ids: string[] = [];
      await record(
        {
          label: label ?? (list.length === 1 ? `Added ${quoted(list[0]!.title)}` : `Added ${list.length} todos`),
          redo: async () => {
            const before = ids;
            ids = [];
            for (const [i, fields] of list.entries()) ids.push(await createOne(fields, before[i]));
          },
          undo: async () => {
            for (const id of ids) await api.deleteTodo(resolve(id));
          },
        },
        label !== undefined || list.length > 1,
      );
    },

    edit(todo: Todo, changes: TodoChanges) {
      const before = Object.fromEntries(Object.keys(changes).map((k) => [k, todo[k as keyof Todo]])) as TodoChanges;
      return record(
        {
          label: `Edited ${quoted(todo.title)}`,
          redo: () => api.editTodo(resolve(todo.id), changes),
          undo: () => api.editTodo(resolve(todo.id), before),
        },
        true,
      );
    },

    /** `rekey`: neighbours that need a new sort key first (see `planDrop`); they keep it on undo. */
    move(moves: Move[], label: string, rekey: { id: string; sort_key: string }[] = [], announce = true) {
      return record(
        {
          label,
          redo: async () => {
            for (const r of rekey) await api.moveTodo(resolve(r.id), { sort_key: r.sort_key });
            for (const m of moves) await api.moveTodo(resolve(m.todo.id), m.to);
          },
          undo: async () => {
            for (const m of moves) await api.moveTodo(resolve(m.todo.id), { date: m.todo.date, sort_key: m.todo.sort_key });
          },
        },
        announce,
      );
    },

    remove(todos: Todo[]) {
      const series = todos.some((t) => t.series_id !== null);
      return record(
        {
          label: todos.length === 1 ? `Deleted ${quoted(todos[0]!.title)}` : `Deleted ${todos.length} todos`,
          redo: async () => {
            for (const t of todos) await api.deleteTodo(resolve(t.id));
          },
          // A series never recreates a deleted date, so an instance comes back as a one-off.
          undo: async () => {
            for (const t of todos) await createOne(fieldsOf(t), resolve(t.id));
            if (series) queueMicrotask(() => say("Restored as a one-off todo, outside its series", false));
          },
        },
        true,
      );
    },

    removeCategory(category: Category) {
      let id = category.id;
      let todos: string[] = [];
      let series: string[] = [];
      return record(
        {
          label: `Deleted category ${quoted(category.name)}`,
          redo: async () => {
            const [dated, undated, all] = await Promise.all([api.todosBetween("1970-01-01", "2999-12-31"), api.backlog(), api.series()]);
            todos = [...dated, ...undated].filter((t) => t.category_id === id).map((t) => t.id);
            series = all.filter((s) => s.category_id === id).map((s) => s.id);
            await api.deleteCategory(id);
          },
          undo: async () => {
            id = await api.createCategory({ name: category.name, color: category.color });
            for (const t of todos) await api.editTodo(resolve(t), { category_id: id });
            for (const s of series) await api.editSeries(s, { category_id: id });
          },
        },
        true,
      );
    },
  };
}

export type History = ReturnType<typeof createHistory>;
