import type { Op } from "./sync.ts";
import type { Rows, Storage, StorageTx, Table } from "./storage.ts";

interface State {
  rows: { [T in Table]: Map<string, Rows[T]> };
  outbox: Op[];
  /** op_ids of outbox ops marked sent. */
  sent: string[];
  cursor: number;
  deviceId: string | null;
}

const clone = <T>(v: T): T => structuredClone(v);

/** In-memory `Storage` for tests and prototypes. A transaction works on a copy and swaps it in on success. */
export class MemoryStorage implements Storage {
  private state: State = { rows: { todos: new Map(), series: new Map(), categories: new Map() }, outbox: [], sent: [], cursor: 0, deviceId: null };
  private queue: Promise<unknown> = Promise.resolve();

  transaction<T>(fn: (tx: StorageTx) => Promise<T>): Promise<T> {
    const run = async () => {
      const s = clone(this.state);
      const tx: StorageTx = {
        getRow: async (table, id) => clone(s.rows[table].get(id) ?? null),
        putRow: async (table, row) => void s.rows[table].set(row.id, clone(row)),
        rowsInCategory: async (table, categoryId) =>
          [...s.rows[table].values()]
            .filter((r) => r.category_id === categoryId && r.deleted_at === null)
            .map(clone) as never,
        outbox: async () => clone(s.outbox),
        appendOp: async (op) => void s.outbox.push(clone(op)),
        replaceOp: async (op) => {
          s.outbox = s.outbox.map((o) => (o.op_id === op.op_id ? clone(op) : o));
        },
        removeOps: async (ids) => {
          s.outbox = s.outbox.filter((o) => !ids.includes(o.op_id));
          s.sent = s.sent.filter((id) => !ids.includes(id));
        },
        markSent: async (ids) => {
          const queued = new Set(s.outbox.map((o) => o.op_id));
          s.sent = [...new Set([...s.sent, ...ids.filter((id) => queued.has(id))])];
        },
        sentOps: async () => [...s.sent],
        getDeviceId: async () => s.deviceId,
        setDeviceId: async (id) => void (s.deviceId = id),
        getCursor: async () => s.cursor,
        setCursor: async (seq) => void (s.cursor = seq),
      };
      const result = await fn(tx);
      this.state = s;
      return result;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}
