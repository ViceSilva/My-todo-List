import type { z } from "zod";
import { OverridableField, type Category, type Series, type Todo } from "./schemas.ts";
import type { Rows, Storage, StorageTx, Table } from "./storage.ts";
import {
  CategoryCreateFields,
  CategoryUpdateFields,
  Op,
  PullResponse,
  PushResponse,
  SeriesCreateFields,
  SeriesUpdateFields,
  SyncNotice,
  TodoCreateFields,
  TodoUpdateFields,
  type Entity,
} from "./sync.ts";

// Client sync engine: docs/architecture.md > Sync protocol and Clients.
// Every action writes the local row and its outbox op in one storage transaction.
// `sync()` pushes the outbox, then pulls and re-applies still-pending ops on top.

/** How the engine reaches the server. `httpTransport` is the real one. */
export interface Transport {
  push(ops: Op[]): Promise<PushResponse>;
  pull(since: number): Promise<PullResponse>;
}

/**
 * The bits of a WebSocket the engine uses (the `ws` package and the browser WebSocket both
 * fit). The caller opens it, since only the caller knows how to attach the bearer token.
 */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: ((err: unknown) => void) | null;
  close(): void;
}

export interface LiveOptions {
  /** Opens a socket to `GET /sync/ws` with the session token. */
  openSocket: () => SocketLike;
  /** Fallback catch-up period (default 5 minutes). */
  pollMs?: number;
  /** Background sync failures (usually just offline). Default: ignored. */
  onError?: (err: unknown) => void;
}

/** Reconnect delay after `attempt` failed connections: 1s, 2s, 4s … capped at 30s. */
const retryDelay = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt);

/** What changed, so the UI knows to query again. */
export type ChangeEvent = { source: "local" | "pull" };

export interface EngineOptions {
  storage: Storage;
  transport: Transport;
  newId?: () => string;
  now?: () => Date;
}

const TABLE: Record<Entity, Table> = { todo: "todos", series: "series", category: "categories" };
const OVERRIDABLE = new Set<string>(OverridableField.options);

type UpdateOp = Extract<Op, { kind: "update" }>;
type Sendable = { base: number; count: number };

export class SyncEngine {
  private readonly storage: Storage;
  private readonly transport: Transport;
  private readonly newId: () => string;
  private readonly now: () => Date;
  private readonly listeners = new Set<(e: ChangeEvent) => void>();
  /** Ops sent in the push now in flight: never merged into. */
  private inFlight = new Set<string>();
  /** Rows our last push changed: their pre-push version and how many of our ops applied. */
  private acked = new Map<string, Sendable>();
  private running: Promise<void> | null = null;
  private live: { opts: LiveOptions; socket: SocketLike | null; attempt: number; timers: Set<ReturnType<typeof setTimeout>> } | null = null;
  private again = false;
  private againPush = false;

  constructor(opts: EngineOptions) {
    this.storage = opts.storage;
    this.transport = opts.transport;
    this.newId = opts.newId ?? (() => crypto.randomUUID());
    this.now = opts.now ?? (() => new Date());
  }

  /** Called after every local write and every pull that changed something. Returns an unsubscribe. */
  onChange(listener: (e: ChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- Actions -------------------------------------------------------------------

  createTodo(fields: z.input<typeof TodoCreateFields>): Promise<string> {
    return this.create("todo", TodoCreateFields.parse(fields));
  }
  editTodo(id: string, fields: z.input<typeof TodoUpdateFields>): Promise<void> {
    return this.update("todo", id, TodoUpdateFields.parse(fields));
  }
  /** Moves a todo to another day (or the backlog with `date: null`) and/or position. */
  moveTodo(id: string, to: { date?: string | null; sort_key: string }): Promise<void> {
    return this.editTodo(id, to);
  }
  async toggleDone(id: string): Promise<void> {
    await this.write(async (tx) => {
      const row = await liveRow(tx, "todos", id);
      return { op_id: this.newId(), entity: "todo", kind: "set_done", id, base_version: row.version, done: !row.done };
    });
  }
  deleteTodo(id: string): Promise<void> {
    return this.remove("todo", id);
  }

  createCategory(fields: z.input<typeof CategoryCreateFields>): Promise<string> {
    return this.create("category", CategoryCreateFields.parse(fields));
  }
  editCategory(id: string, fields: z.input<typeof CategoryUpdateFields>): Promise<void> {
    return this.update("category", id, CategoryUpdateFields.parse(fields));
  }
  deleteCategory(id: string): Promise<void> {
    return this.remove("category", id);
  }

  /** The series row shows at once; its instances arrive with the next pull. */
  createSeries(fields: z.input<typeof SeriesCreateFields>): Promise<string> {
    return this.create("series", SeriesCreateFields.parse(fields));
  }
  editSeries(id: string, fields: z.input<typeof SeriesUpdateFields>): Promise<void> {
    return this.update("series", id, SeriesUpdateFields.parse(fields));
  }
  deleteSeries(id: string): Promise<void> {
    return this.remove("series", id);
  }

  private async create(entity: Entity, fields: object): Promise<string> {
    const id = this.newId();
    await this.write(async () => Op.parse({ op_id: this.newId(), entity, kind: "create", id, fields }));
    return id;
  }

  private async update(entity: Entity, id: string, fields: Record<string, unknown>): Promise<void> {
    await this.write(async (tx) => {
      const row = await liveRow(tx, TABLE[entity], id);
      if (entity === "todo" && "title" in fields && (row as Todo).series_id !== null) {
        throw new Error("cannot rename a series instance; rename the series");
      }
      return { op_id: this.newId(), entity, kind: "update", id, base_version: row.version, fields } as Op;
    });
  }

  private async remove(entity: Entity, id: string): Promise<void> {
    await this.write(async (tx) => {
      const row = await liveRow(tx, TABLE[entity], id);
      return { op_id: this.newId(), entity, kind: "delete", id, base_version: row.version } as Op;
    });
  }

  /** Builds the op inside a transaction, applies it locally and queues it (merged where safe). */
  private async write(build: (tx: StorageTx) => Promise<Op>): Promise<void> {
    await this.storage.transaction(async (tx) => {
      const op = await build(tx);
      await applyLocal(tx, op, this.now());
      await this.enqueue(tx, op);
    });
    this.emit("local");
    // A sync in progress pushes this op in one more round.
    if (this.running) this.again = this.againPush = true;
    else if (this.live) this.background(this.sync());
  }

  /**
   * Two edits to one row with the same base would make the server drop the second one's
   * fields (it sees its own first edit as a newer change), so an update folds into the
   * row's queued, unsent create or update, and a set_done replaces an unsent set_done.
   */
  private async enqueue(tx: StorageTx, op: Op): Promise<void> {
    const queued = (await tx.outbox()).filter(
      (o) => o.entity === op.entity && o.id === op.id && !this.inFlight.has(o.op_id),
    );
    const last = queued.at(-1);
    if (op.kind === "update") {
      const target = queued.filter((o) => o.kind === "create" || o.kind === "update").at(-1);
      if (target && !queued.some((o) => o.kind === "delete")) {
        return tx.replaceOp({ ...target, fields: { ...target.fields, ...op.fields } } as Op);
      }
    }
    if (op.kind === "set_done" && last) {
      if (last.kind === "set_done") return tx.replaceOp({ ...last, done: op.done });
      if (last.kind === "create" && last.entity === "todo") {
        return tx.replaceOp({ ...last, fields: { ...last.fields, done: op.done } });
      }
    }
    await tx.appendOp(op);
  }

  // ---- Live: WebSocket and catch-up triggers ------------------------------------------

  /**
   * Starts syncing on its own: catches up now, keeps a WebSocket open (reconnecting with
   * backoff, catching up on every connect), pulls when a notice shows a seq above the
   * cursor, pushes after every local write, and catches up on a slow timer.
   */
  start(opts: LiveOptions): void {
    if (this.live) return;
    const live = { opts, socket: null as SocketLike | null, attempt: 0, timers: new Set<ReturnType<typeof setTimeout>>() };
    this.live = live;

    const connect = () => {
      if (this.live !== live) return;
      const socket = opts.openSocket();
      live.socket = socket;
      socket.onopen = () => {
        live.attempt = 0;
        this.background(this.sync());
      };
      socket.onmessage = (ev) => this.background(this.onNotice(ev.data));
      socket.onerror = () => {}; // a close always follows
      socket.onclose = () => {
        if (this.live !== live || live.socket !== socket) return;
        live.socket = null;
        const t = setTimeout(() => {
          live.timers.delete(t);
          connect();
        }, retryDelay(live.attempt++));
        live.timers.add(t);
      };
    };

    this.background(this.sync());
    connect();
    live.timers.add(setInterval(() => this.background(this.sync()), opts.pollMs ?? 5 * 60_000));
  }

  /** Closes the socket and stops every timer. Local actions keep working. */
  stop(): void {
    const live = this.live;
    if (!live) return;
    this.live = null;
    for (const t of live.timers) clearTimeout(t), clearInterval(t);
    live.socket?.close();
  }

  /** Call when the app window regains focus. */
  focus(): void {
    if (this.live) this.background(this.sync());
  }

  private async onNotice(data: unknown): Promise<void> {
    const notice = SyncNotice.safeParse(JSON.parse(String(data)));
    if (!notice.success) return;
    const cursor = await this.storage.transaction((tx) => tx.getCursor());
    if (notice.data.seq > cursor) await this.pull();
  }

  private background(p: Promise<void>): void {
    const onError = this.live?.opts.onError;
    p.catch((err) => onError?.(err));
  }

  // ---- Sync ----------------------------------------------------------------------

  /**
   * Pushes the outbox, then pulls everything since the cursor. Calls made while a sync
   * runs share it and trigger one more round, so nothing written meanwhile waits for
   * the next trigger. Rejects if the server can't be reached; the outbox stays queued.
   */
  sync(): Promise<void> {
    return this.run(true);
  }

  /** Pulls without pushing first (on a WebSocket notice). Shares a running sync like `sync()`. */
  pull(): Promise<void> {
    return this.run(false);
  }

  private run(push: boolean): Promise<void> {
    if (this.running) {
      this.again = true;
      this.againPush ||= push;
      return this.running;
    }
    const cycle = async () => {
      try {
        let withPush = push;
        do {
          this.again = false;
          this.againPush = false;
          if (withPush) await this.pushOutbox();
          await this.pullChanges();
          withPush = this.againPush;
        } while (this.again);
      } finally {
        this.running = null;
      }
    };
    this.running = cycle();
    return this.running;
  }

  private async pushOutbox(): Promise<void> {
    const ops = await this.storage.transaction((tx) => tx.outbox());
    if (ops.length === 0) return;
    this.inFlight = new Set(ops.map((o) => o.op_id));
    try {
      const res = PushResponse.parse(await this.transport.push(ops));
      const byId = new Map(ops.map((o) => [o.op_id, o]));
      for (const r of res.results) {
        const op = byId.get(r.op_id);
        if (r.status !== "applied" || !op || op.kind === "create") continue;
        const key = `${op.entity}:${op.id}`;
        const prev = this.acked.get(key);
        this.acked.set(key, { base: prev?.base ?? op.base_version, count: (prev?.count ?? 0) + 1 });
      }
      // Every status is final: the next pull shows the server's truth.
      await this.storage.transaction((tx) => tx.removeOps(res.results.map((r) => r.op_id)));
    } finally {
      this.inFlight = new Set();
    }
  }

  private async pullChanges(): Promise<void> {
    const since = await this.storage.transaction((tx) => tx.getCursor());
    const res = PullResponse.parse(await this.transport.pull(since));
    const changed = res.categories.length + res.series.length + res.todos.length > 0;
    await this.storage.transaction(async (tx) => {
      const pulled: [Entity, Rows[Table]][] = [
        ...res.categories.map((r) => ["category", r] as [Entity, Category]),
        ...res.series.map((r) => ["series", r] as [Entity, Series]),
        ...res.todos.map((r) => ["todo", r] as [Entity, Todo]),
      ];
      // The server is the truth: overwrite, then re-apply still-pending ops on top.
      for (const [entity, row] of pulled) await tx.putRow(TABLE[entity], row as never);
      const pending = await tx.outbox();
      for (const op of pending) await applyLocal(tx, op, this.now());
      await this.rebaseOwnEdits(tx, pulled, pending);
      await tx.setCursor(res.seq);
    });
    if (changed) this.emit("pull");
  }

  /**
   * An edit queued while our earlier edit to the same row was in flight still carries the
   * old base, so the server would treat our own earlier edit as a competing change. If the
   * pulled row's version shows that only our ops touched it since that base, move the
   * pending ops' base up to it; otherwise keep the old base (someone else's change wins).
   */
  private async rebaseOwnEdits(tx: StorageTx, pulled: [Entity, Rows[Table]][], pending: Op[]): Promise<void> {
    for (const [entity, row] of pulled) {
      const key = `${entity}:${row.id}`;
      const mine = this.acked.get(key);
      if (!mine) continue;
      this.acked.delete(key);
      if (row.version !== mine.base + mine.count) continue;
      for (const op of pending) {
        if (op.entity === entity && op.id === row.id && op.kind !== "create" && op.base_version === mine.base) {
          await tx.replaceOp({ ...op, base_version: row.version });
        }
      }
    }
  }

  private emit(source: ChangeEvent["source"]): void {
    for (const l of this.listeners) l({ source });
  }
}

async function liveRow<T extends Table>(tx: StorageTx, table: T, id: string): Promise<Rows[T]> {
  const row = await tx.getRow(table, id);
  if (!row || row.deleted_at !== null) throw new Error(`${table} ${id} not found`);
  return row;
}

/** Placeholders for a row the server hasn't seen yet: version 0 and seq 0 until the first pull. */
const unsynced = { version: 0, field_versions: {}, seq: 0, deleted_at: null };

/**
 * Applies one op to the local copy, the way the server would without conflicts. Safe to
 * re-apply (rebase runs every pending op again over freshly pulled rows).
 */
async function applyLocal(tx: StorageTx, op: Op, now: Date): Promise<void> {
  const table = TABLE[op.entity];
  const row = await tx.getRow(table, op.id);

  if (op.kind === "create") {
    if (row) return; // already pulled, or applied before
    const extra =
      op.entity === "todo"
        ? { series_id: null, series_date: null, overridden_fields: [], deleted_by: null }
        : op.entity === "series"
          ? { generated_until: null }
          : {};
    return tx.putRow(table, { ...op.fields, ...extra, ...unsynced, id: op.id } as never);
  }
  if (!row || row.deleted_at !== null) return; // the server drops it too

  if (op.kind === "delete") {
    const deleted_at = now.toISOString();
    await tx.putRow(table, { ...row, deleted_at, ...(op.entity === "todo" ? { deleted_by: "user" } : {}) } as never);
    if (op.entity === "category") {
      for (const t of ["todos", "series"] as const) {
        for (const r of await tx.rowsInCategory(t, op.id)) await tx.putRow(t, { ...r, category_id: null } as never);
      }
    }
    return;
  }
  if (op.kind === "set_done") return tx.putRow("todos", { ...(row as Todo), done: op.done });

  const next = { ...row, ...(op as UpdateOp).fields } as Rows[Table];
  if (op.entity === "todo" && (row as Todo).series_id !== null) {
    const todo = next as Todo;
    const added = Object.keys(op.fields).filter((f) => OVERRIDABLE.has(f) && !todo.overridden_fields.includes(f as never));
    todo.overridden_fields = [...todo.overridden_fields, ...(added as Todo["overridden_fields"])];
  }
  await tx.putRow(table, next as never);
}
