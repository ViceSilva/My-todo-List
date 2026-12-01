import Database from "better-sqlite3";
import type { Category, Op, Series, Storage, StorageTx, Table, Todo } from "@todo/core";

// The desktop's local database: core's `Storage` for the sync engine plus the read
// queries the UI needs (docs/architecture.md > Clients). Each synced row is stored as
// JSON with generated columns for the fields queries filter on.

const SCHEMA_VERSION = 2;
const TABLES: Table[] = ["todos", "series", "categories"];

/** Upgrades from each older `user_version` (index = from version). */
const MIGRATIONS: Record<number, string> = {
  // `sent`: pushed at least once, so never folded into again. Version 1 tracked this only in
  // memory, so an op it queued may have been pushed already: count every queued op as sent.
  1: "ALTER TABLE outbox ADD COLUMN sent INTEGER NOT NULL DEFAULT 0; UPDATE outbox SET sent = 1;",
};

const SCHEMA = `
  CREATE TABLE todos (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    date TEXT GENERATED ALWAYS AS (json_extract(data, '$.date')) VIRTUAL,
    sort_key TEXT GENERATED ALWAYS AS (json_extract(data, '$.sort_key')) VIRTUAL,
    category_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.category_id')) VIRTUAL,
    live INTEGER GENERATED ALWAYS AS (json_extract(data, '$.deleted_at') IS NULL) VIRTUAL
  );
  CREATE INDEX todos_date ON todos (date, sort_key) WHERE live;
  CREATE INDEX todos_category ON todos (category_id) WHERE live;
  CREATE TABLE series (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    category_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.category_id')) VIRTUAL,
    live INTEGER GENERATED ALWAYS AS (json_extract(data, '$.deleted_at') IS NULL) VIRTUAL
  );
  CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    name TEXT GENERATED ALWAYS AS (json_extract(data, '$.name')) VIRTUAL,
    live INTEGER GENERATED ALWAYS AS (json_extract(data, '$.deleted_at') IS NULL) VIRTUAL
  );
  CREATE TABLE outbox (pos INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE, op TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const parse = <T>(rows: unknown[]): T[] => (rows as { data: string }[]).map((r) => JSON.parse(r.data) as T);

export class SqliteStorage implements Storage {
  private readonly db: Database.Database;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly tx: StorageTx;

  /** `nativeBinding`: path to a better-sqlite3 build for the running runtime (Electron passes its own). */
  constructor(file: string, opts: { nativeBinding?: string } = {}) {
    this.db = new Database(file, opts.nativeBinding ? { nativeBinding: opts.nativeBinding } : {});
    this.db.pragma("journal_mode = WAL");
    const version = this.db.pragma("user_version", { simple: true }) as number;
    this.db.transaction(() => {
      if (version === 0) this.db.exec(SCHEMA);
      else for (let v = version; v < SCHEMA_VERSION; v++) this.db.exec(MIGRATIONS[v]!);
      this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
    const db = this.db;
    const meta = (key: string) => (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
    this.tx = {
      getRow: async (table, id) => {
        const r = db.prepare(`SELECT data FROM ${table} WHERE id = ?`).get(id) as { data: string } | undefined;
        return r ? JSON.parse(r.data) : null;
      },
      putRow: async (table, row) => {
        db.prepare(`INSERT OR REPLACE INTO ${table} (id, data) VALUES (?, ?)`).run(row.id, JSON.stringify(row));
      },
      rowsInCategory: async (table, categoryId) =>
        parse(db.prepare(`SELECT data FROM ${table} WHERE category_id = ? AND live`).all(categoryId)),
      outbox: async () => (db.prepare("SELECT op FROM outbox ORDER BY pos").all() as { op: string }[]).map((r) => JSON.parse(r.op) as Op),
      appendOp: async (op) => {
        db.prepare("INSERT INTO outbox (op_id, op) VALUES (?, ?)").run(op.op_id, JSON.stringify(op));
      },
      replaceOp: async (op) => {
        db.prepare("UPDATE outbox SET op = ? WHERE op_id = ?").run(JSON.stringify(op), op.op_id);
      },
      removeOps: async (ids) => {
        const del = db.prepare("DELETE FROM outbox WHERE op_id = ?");
        for (const id of ids) del.run(id);
      },
      markSent: async (ids) => {
        const mark = db.prepare("UPDATE outbox SET sent = 1 WHERE op_id = ?");
        for (const id of ids) mark.run(id);
      },
      sentOps: async () =>
        (db.prepare("SELECT op_id FROM outbox WHERE sent ORDER BY pos").all() as { op_id: string }[]).map((r) => r.op_id),
      // Kept in `meta`, so `resetForAccount` (a wipe) clears it and the next push makes a new one.
      getDeviceId: async () => meta("device_id") ?? null,
      setDeviceId: async (id) => {
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('device_id', ?)").run(id);
      },
      getCursor: async () => Number(meta("cursor") ?? 0),
      setCursor: async (seq) => {
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('cursor', ?)").run(String(seq));
      },
    };
  }

  /**
   * One transaction at a time (queued), so the async `fn` can hold BEGIN/COMMIT on the
   * single connection. UI queries go through the same queue and never see a half-done write.
   */
  transaction<T>(fn: (tx: StorageTx) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this.tx);
        this.db.exec("COMMIT");
        return result;
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    });
  }

  /** Live todos dated `from`..`to` (inclusive), by date, sort_key, then id (the manual order, `compareKeyed`). */
  todosBetween(from: string, to: string, categoryId?: string): Promise<Todo[]> {
    return this.read<Todo>(
      `SELECT data FROM todos WHERE live AND date BETWEEN ? AND ? ${categoryId ? "AND category_id = ?" : ""} ORDER BY date, sort_key, id`,
      [from, to, ...(categoryId ? [categoryId] : [])],
    );
  }

  /** Live backlog todos (no date), by sort_key then id. */
  backlog(categoryId?: string): Promise<Todo[]> {
    return this.read<Todo>(
      `SELECT data FROM todos WHERE live AND date IS NULL ${categoryId ? "AND category_id = ?" : ""} ORDER BY sort_key, id`,
      categoryId ? [categoryId] : [],
    );
  }

  categories(): Promise<Category[]> {
    return this.read<Category>("SELECT data FROM categories WHERE live ORDER BY name COLLATE NOCASE, id", []);
  }

  series(): Promise<Series[]> {
    return this.read<Series>("SELECT data FROM series WHERE live ORDER BY json_extract(data, '$.title') COLLATE NOCASE, id", []);
  }

  /** Account the local data belongs to (e.g. server URL), or null on a fresh database. */
  account(): Promise<string | null> {
    return this.serial(async () => (this.db.prepare("SELECT value FROM meta WHERE key = 'account'").get() as { value: string } | undefined)?.value ?? null);
  }

  /** Wipes every synced row, the outbox, the cursor and the device id, and records the new owner. */
  resetForAccount(account: string): Promise<void> {
    return this.serial(async () => {
      this.db.transaction(() => {
        for (const t of TABLES) this.db.exec(`DELETE FROM ${t}`);
        this.db.exec("DELETE FROM outbox; DELETE FROM meta;");
        this.db.prepare("INSERT INTO meta (key, value) VALUES ('account', ?)").run(account);
      })();
    });
  }

  close(): void {
    this.db.close();
  }

  private read<T>(sql: string, params: unknown[]): Promise<T[]> {
    return this.serial(async () => parse<T>(this.db.prepare(sql).all(...params)));
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}

