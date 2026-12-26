import type { Category, Op, Series, Storage, StorageTx, Table, Todo } from "@todo/core";

// The phone's local database: core's `Storage` for the sync engine plus the read queries the
// UI needs. Same schema as the desktop's SqliteStorage; each synced row is JSON with generated
// columns for the fields queries filter on. Written against `Db` so tests can run it on
// node:sqlite and the app on expo-sqlite.

/** The few SQLite calls this file needs. */
export interface Db {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: (string | number | null)[]): Promise<void>;
  all<T>(sql: string, params?: (string | number | null)[]): Promise<T[]>;
}

const SCHEMA_VERSION = 2;
const TABLES: Table[] = ["todos", "series", "categories"];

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

const parse = <T>(rows: { data: string }[]): T[] => rows.map((r) => JSON.parse(r.data) as T);

export class MobileStorage implements Storage {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly tx: StorageTx;

  private constructor(private readonly db: Db) {
    const meta = async (key: string) => (await db.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key]))[0]?.value;
    const setMeta = (key: string, value: string) => db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [key, value]);
    this.tx = {
      getRow: async (table, id) => {
        const r = (await db.all<{ data: string }>(`SELECT data FROM ${table} WHERE id = ?`, [id]))[0];
        return r ? JSON.parse(r.data) : null;
      },
      putRow: (table, row) => db.run(`INSERT OR REPLACE INTO ${table} (id, data) VALUES (?, ?)`, [row.id, JSON.stringify(row)]),
      rowsInCategory: async (table, categoryId) =>
        parse(await db.all<{ data: string }>(`SELECT data FROM ${table} WHERE category_id = ? AND live`, [categoryId])),
      outbox: async () => (await db.all<{ op: string }>("SELECT op FROM outbox ORDER BY pos")).map((r) => JSON.parse(r.op) as Op),
      appendOp: (op) => db.run("INSERT INTO outbox (op_id, op) VALUES (?, ?)", [op.op_id, JSON.stringify(op)]),
      replaceOp: (op) => db.run("UPDATE outbox SET op = ? WHERE op_id = ?", [JSON.stringify(op), op.op_id]),
      removeOps: async (ids) => {
        for (const id of ids) await db.run("DELETE FROM outbox WHERE op_id = ?", [id]);
      },
      markSent: async (ids) => {
        for (const id of ids) await db.run("UPDATE outbox SET sent = 1 WHERE op_id = ?", [id]);
      },
      sentOps: async () => (await db.all<{ op_id: string }>("SELECT op_id FROM outbox WHERE sent ORDER BY pos")).map((r) => r.op_id),
      // Kept in `meta`, so `resetForAccount` (a wipe) clears it and the next push makes a new one.
      getDeviceId: async () => (await meta("device_id")) ?? null,
      setDeviceId: (id) => setMeta("device_id", id),
      getCursor: async () => Number((await meta("cursor")) ?? 0),
      setCursor: (seq) => setMeta("cursor", String(seq)),
    };
  }

  /** Opens `db`, creating the schema on a fresh database. */
  static async open(db: Db): Promise<MobileStorage> {
    const [{ user_version } = { user_version: 0 }] = await db.all<{ user_version: number }>("PRAGMA user_version");
    if (user_version === 0) {
      await db.exec("BEGIN");
      await db.exec(SCHEMA);
      await db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      await db.exec("COMMIT");
    }
    return new MobileStorage(db);
  }

  /** One transaction at a time (queued); UI reads share the queue and never see a half-done write. */
  transaction<T>(fn: (tx: StorageTx) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      await this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this.tx);
        await this.db.exec("COMMIT");
        return result;
      } catch (err) {
        await this.db.exec("ROLLBACK");
        throw err;
      }
    });
  }

  /** Live todos dated `from`..`to` (inclusive), by date, sort_key, then id. */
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

  /** Account the local data belongs to (server URL and email), or null on a fresh database. */
  account(): Promise<string | null> {
    return this.serial(async () => (await this.db.all<{ value: string }>("SELECT value FROM meta WHERE key = 'account'"))[0]?.value ?? null);
  }

  /** Wipes every synced row, the outbox, the cursor and the device id, and records the new owner. */
  resetForAccount(account: string): Promise<void> {
    return this.serial(async () => {
      await this.db.exec("BEGIN");
      try {
        for (const t of TABLES) await this.db.exec(`DELETE FROM ${t}`);
        await this.db.exec("DELETE FROM outbox; DELETE FROM meta;");
        await this.db.run("INSERT INTO meta (key, value) VALUES ('account', ?)", [account]);
        await this.db.exec("COMMIT");
      } catch (err) {
        await this.db.exec("ROLLBACK");
        throw err;
      }
    });
  }

  private read<T>(sql: string, params: (string | number | null)[]): Promise<T[]> {
    return this.serial(async () => parse<T>(await this.db.all<{ data: string }>(sql, params)));
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}
