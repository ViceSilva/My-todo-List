import type { Category, Series, Todo } from "./schemas.ts";
import type { Op } from "./sync.ts";

// Storage interface the sync engine is written against (docs/architecture.md > Clients).
// Desktop implements it with better-sqlite3, Android with expo-sqlite, tests with MemoryStorage.

export interface Rows {
  todos: Todo;
  series: Series;
  categories: Category;
}
export type Table = keyof Rows;

export interface StorageTx {
  getRow<T extends Table>(table: T, id: string): Promise<Rows[T] | null>;
  /** Insert or replace by id. */
  putRow<T extends Table>(table: T, row: Rows[T]): Promise<void>;
  /** Live (not deleted) todos or series in a category; used when a category is deleted. */
  rowsInCategory<T extends "todos" | "series">(table: T, categoryId: string): Promise<Rows[T][]>;

  /** Pending ops, oldest first. */
  outbox(): Promise<Op[]>;
  appendOp(op: Op): Promise<void>;
  /** Replace the queued op with the same `op_id`, keeping its position and its sent mark. */
  replaceOp(op: Op): Promise<void>;
  removeOps(opIds: string[]): Promise<void>;
  /**
   * Marks queued ops as sent: pushed at least once, so the server may have applied them.
   * Persisted, so it survives an app restart; a sent op is never changed again.
   */
  markSent(opIds: string[]): Promise<void>;
  /** `op_id`s of the queued ops marked sent. */
  sentOps(): Promise<string[]>;

  /**
   * This device's id (the writer the server records for its changes, ADR 0001), or null
   * before the first push. Set once by the engine; kept across sign-ins to the same
   * account and cleared only when the local data is wiped.
   */
  getDeviceId(): Promise<string | null>;
  setDeviceId(id: string): Promise<void>;

  /** Pull cursor: the highest server `seq` this device has pulled (0 at first). */
  getCursor(): Promise<number>;
  setCursor(seq: number): Promise<void>;
}

export interface Storage {
  /**
   * Runs `fn` atomically: either every write lands or none does. The engine never runs
   * two transactions at once, so a sync driver may implement this with BEGIN/COMMIT.
   */
  transaction<T>(fn: (tx: StorageTx) => Promise<T>): Promise<T>;
}
