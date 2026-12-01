import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "./memoryStorage.ts";
import { SyncEngine, type SocketLike, type Transport } from "./engine.ts";

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  closed = false;
  open() {
    this.onopen?.();
  }
  send(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop() {
    this.onclose?.();
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
}

function setup() {
  const calls: string[] = [];
  let serverSeq = 0;
  const transport: Transport = {
    async push(ops) {
      calls.push("push");
      return { seq: serverSeq, results: ops.map((o) => ({ op_id: o.op_id, status: "applied" as const })) };
    },
    async pull(since) {
      calls.push(`pull ${since}`);
      return { seq: serverSeq, categories: [], series: [], todos: [] };
    },
  };
  const sockets: FakeSocket[] = [];
  const engine = new SyncEngine({ storage: new MemoryStorage(), transport });
  const live = {
    openSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    pollMs: 60_000,
  };
  return { engine, live, calls, sockets, setServerSeq: (s: number) => (serverSeq = s) };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("live sync", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("catches up on start, on (re)connect, on focus and on a slow timer", async () => {
    const { engine, live, calls, sockets } = setup();
    engine.start(live);
    await settle();
    expect(calls).toEqual(["pull 0"]); // nothing to push yet

    sockets[0]!.open();
    await settle();
    engine.focus();
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual(["pull 0", "pull 0", "pull 0", "pull 0"]);
    engine.stop();
  });

  it("pulls when the server announces a seq above the cursor, and only then", async () => {
    const { engine, live, calls, sockets, setServerSeq } = setup();
    engine.start(live);
    sockets[0]!.open();
    await settle();
    calls.length = 0;

    sockets[0]!.send({ type: "seq", seq: 0 });
    await settle();
    expect(calls).toEqual([]);

    setServerSeq(7);
    sockets[0]!.send({ type: "seq", seq: 7 });
    await settle();
    expect(calls).toEqual(["pull 0"]);
    sockets[0]!.send({ type: "seq", seq: 7 });
    await settle();
    expect(calls).toEqual(["pull 0"]);
    engine.stop();
  });

  it("reconnects with growing delays after the socket drops, and stops for good on stop()", async () => {
    const { engine, live, sockets } = setup();
    engine.start(live);
    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.drop();
    await vi.advanceTimersByTimeAsync(1999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);

    engine.stop();
    expect(sockets[2]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(3);
  });

  it("pushes local writes right away while started", async () => {
    const { engine, live, calls } = setup();
    engine.start(live);
    await settle();
    calls.length = 0;
    await engine.createTodo({ title: "x", sort_key: "a0" });
    await settle();
    expect(calls).toEqual(["push", "pull 0"]);
    engine.stop();
  });
});
