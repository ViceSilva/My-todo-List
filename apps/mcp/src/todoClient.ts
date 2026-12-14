import type { z } from "zod";
import {
  CategoryCreateFields,
  CategoryUpdateFields,
  SeriesCreateFields,
  SeriesUpdateFields,
  TodoCreateFields,
  TodoUpdateFields,
  endKey,
  httpTransport,
  orderBacklog,
  orderDay,
  planDrop,
  today,
  type Category,
  type Entity,
  type LocalDate,
  type Op,
  type Rows,
  type Series,
  type Table,
  type Todo,
  type Transport,
} from "@todo/core";

// The MCP server's view of the account: another device, but one without a local database or
// outbox. Every call pulls first, so ops are built on fresh versions, and every write waits
// for the server's answer, so Claude learns at once whether a change landed.

export interface TodoClientOptions {
  /** Server origin, e.g. `https://api.example.com`. */
  baseUrl: string;
  /** Session token from `pnpm --filter @todo/mcp login`. */
  token: string;
  fetch?: typeof fetch;
  /** Overrides the HTTP transport (tests). */
  transport?: Transport;
  now?: () => Date;
}

/** Todo fields Claude may edit in place; the date and position change with `moveTodo`. */
export type TodoEdit = Omit<z.input<typeof TodoUpdateFields>, "date" | "sort_key">;

export class TodoClient {
  private readonly transport: Transport;
  private readonly now: () => Date;
  /** The writer the server records for this process's changes (ADR 0001). */
  private readonly deviceId = crypto.randomUUID();
  private cursor = 0;
  private readonly rows: { [T in Table]: Map<string, Rows[T]> } = { todos: new Map(), series: new Map(), categories: new Map() };

  constructor(opts: TodoClientOptions) {
    this.transport = opts.transport ?? httpTransport({ baseUrl: opts.baseUrl, token: opts.token, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    this.now = opts.now ?? (() => new Date());
  }

  /** Today's date in the app's time zone (America/Santiago). */
  today(): LocalDate {
    return today(this.now());
  }

  /** Pulls every change since the last pull. */
  async refresh(): Promise<void> {
    const res = await this.transport.pull(this.cursor);
    for (const r of res.categories) this.rows.categories.set(r.id, r);
    for (const r of res.series) this.rows.series.set(r.id, r);
    for (const r of res.todos) this.rows.todos.set(r.id, r);
    this.cursor = res.seq;
  }

  // ---- Reads (call `refresh` first) --------------------------------------------------

  /** Live todos dated `from`..`to`, by date, then as the day column shows them. */
  todosBetween(from: LocalDate, to: LocalDate, categoryId?: string): Todo[] {
    const inRange = this.live("todos").filter((t) => t.date !== null && t.date >= from && t.date <= to && inCategory(t, categoryId));
    const days = [...new Set(inRange.map((t) => t.date!))].sort();
    return days.flatMap((d) => orderDay(inRange.filter((t) => t.date === d)));
  }

  backlog(categoryId?: string): Todo[] {
    return orderBacklog(this.live("todos").filter((t) => t.date === null && inCategory(t, categoryId)));
  }

  categories(): Category[] {
    return this.live("categories").sort((a, b) => a.name.localeCompare(b.name));
  }

  series(): Series[] {
    return this.live("series").sort((a, b) => a.title.localeCompare(b.title));
  }

  todo(id: string): Todo {
    return this.get("todos", id);
  }

  // ---- Todos -------------------------------------------------------------------------

  /** Adds a todo at the end of its day (or the backlog with `date: null`), as quick-add does. */
  async createTodo(fields: TodoEdit & { title: string; date?: LocalDate | null; done?: boolean }): Promise<Todo> {
    await this.refresh();
    const date = fields.date ?? null;
    const sort_key = endKey(this.column(date), date !== null);
    const id = crypto.randomUUID();
    const create = TodoCreateFields.parse({ ...fields, date, sort_key });
    await this.push([{ op_id: crypto.randomUUID(), entity: "todo", kind: "create", id, fields: create }]);
    return this.todo(id);
  }

  async editTodo(id: string, fields: TodoEdit): Promise<Todo> {
    const parsed = TodoUpdateFields.parse(fields);
    await this.refresh();
    const row = this.todo(id);
    if ("title" in parsed && row.series_id !== null) {
      throw new Error("This todo belongs to a repeating series; its title comes from the series. Rename the series instead.");
    }
    await this.push([this.update("todo", row, parsed)]);
    return this.todo(id);
  }

  /**
   * Moves a todo to `date` (null = backlog), above `beforeId` or at the end of the column,
   * the way a drag and drop does. Timed todos sit by start time on a day, so only their date moves.
   */
  async moveTodo(id: string, to: { date: LocalDate | null; beforeId?: string | null }): Promise<Todo> {
    await this.refresh();
    const moving = this.todo(id);
    const before = to.beforeId ? this.todo(to.beforeId) : null;
    if (before && before.date !== to.date) throw new Error(`Todo ${before.id} is not in that column.`);
    const plan = planDrop(moving, { date: to.date, before }, this.column(to.date));
    if (!plan) return moving;
    const { rekey, ...fields } = plan;
    const ops: Op[] = rekey.map((r) => this.update("todo", this.todo(r.id), { sort_key: r.sort_key }));
    ops.push(this.update("todo", moving, fields));
    await this.push(ops);
    return this.todo(id);
  }

  async setDone(id: string, done: boolean): Promise<Todo> {
    await this.refresh();
    const row = this.todo(id);
    if (row.done === done) return row;
    await this.push([{ op_id: crypto.randomUUID(), entity: "todo", kind: "set_done", id, base_version: row.version, done }]);
    return this.todo(id);
  }

  async deleteTodo(id: string): Promise<void> {
    await this.refresh();
    await this.push([this.remove("todo", this.todo(id))]);
  }

  // ---- Categories --------------------------------------------------------------------

  async createCategory(fields: z.input<typeof CategoryCreateFields>): Promise<Category> {
    const id = await this.create("category", CategoryCreateFields.parse(fields));
    return this.get("categories", id);
  }

  async editCategory(id: string, fields: z.input<typeof CategoryUpdateFields>): Promise<Category> {
    const parsed = CategoryUpdateFields.parse(fields);
    await this.refresh();
    await this.push([this.update("category", this.get("categories", id), parsed)]);
    return this.get("categories", id);
  }

  /** Its todos and series become uncategorized. */
  async deleteCategory(id: string): Promise<void> {
    await this.refresh();
    await this.push([this.remove("category", this.get("categories", id))]);
  }

  // ---- Series ------------------------------------------------------------------------

  /** The server generates the instances (four weeks ahead) in the same transaction. */
  async createSeries(fields: z.input<typeof SeriesCreateFields>): Promise<Series> {
    const id = await this.create("series", SeriesCreateFields.parse(fields));
    return this.get("series", id);
  }

  async editSeries(id: string, fields: z.input<typeof SeriesUpdateFields>): Promise<Series> {
    const parsed = SeriesUpdateFields.parse(fields);
    await this.refresh();
    await this.push([this.update("series", this.get("series", id), parsed)]);
    return this.get("series", id);
  }

  /** Removes the series and its unfinished instances from today on (and in the backlog). */
  async deleteSeries(id: string): Promise<void> {
    await this.refresh();
    await this.push([this.remove("series", this.get("series", id))]);
  }

  // ---- Internals ---------------------------------------------------------------------

  private live<T extends Table>(table: T): Rows[T][] {
    return [...(this.rows[table] as Map<string, Rows[T]>).values()].filter((r) => r.deleted_at === null);
  }

  private get<T extends Table>(table: T, id: string): Rows[T] {
    const row = (this.rows[table] as Map<string, Rows[T]>).get(id);
    if (!row || row.deleted_at !== null) throw new Error(`No ${NOUN[table]} with id ${id}.`);
    return row;
  }

  /** The live todos in column `date` (null = backlog). */
  private column(date: LocalDate | null): Todo[] {
    return this.live("todos").filter((t) => t.date === date);
  }

  private async create(entity: Entity, fields: object): Promise<string> {
    await this.refresh();
    const id = crypto.randomUUID();
    await this.push([{ op_id: crypto.randomUUID(), entity, kind: "create", id, fields } as Op]);
    return id;
  }

  private update(entity: Entity, row: { id: string; version: number }, fields: object): Op {
    return { op_id: crypto.randomUUID(), entity, kind: "update", id: row.id, base_version: row.version, fields } as Op;
  }

  private remove(entity: Entity, row: { id: string; version: number }): Op {
    return { op_id: crypto.randomUUID(), entity, kind: "delete", id: row.id, base_version: row.version } as Op;
  }

  /** Pushes `ops` in order, then pulls. Throws if the server refused or ignored the last one. */
  private async push(ops: Op[]): Promise<void> {
    const res = await this.transport.push(ops, this.deviceId);
    await this.refresh();
    const last = ops.at(-1)!;
    const result = res.results.find((r) => r.op_id === last.op_id);
    if (!result) throw new Error("The server did not answer the change.");
    const what = `${last.kind} ${last.entity} ${last.id}`;
    if (result.status === "rejected") throw new Error(`The server rejected ${what}${result.reason ? `: ${result.reason}` : ""}.`);
    if (result.status === "dropped") {
      throw new Error(`The server dropped ${what}: it was deleted, or changed on another device meanwhile. Read it again and retry.`);
    }
    if (result.dropped_fields?.length) {
      throw new Error(`Saved, except ${result.dropped_fields.join(", ")}: changed on another device meanwhile. Read it again and retry those.`);
    }
  }
}

const NOUN: Record<Table, string> = { todos: "todo", series: "series", categories: "category" };

function inCategory(t: Todo, categoryId: string | undefined): boolean {
  return categoryId === undefined || t.category_id === categoryId;
}
