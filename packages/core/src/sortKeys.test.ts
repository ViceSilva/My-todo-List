import { describe, expect, it } from "vitest";
import { compareKeyed, keyAfter, keyBefore, keyBetween, keysBetween, placeAt } from "./sortKeys.ts";

const sorted = (keys: string[]) => [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

describe("sort keys", () => {
  it("keyBetween sorts strictly between its neighbours", () => {
    const a = keyBetween(null, null);
    const c = keyAfter(a);
    const b = keyBetween(a, c);
    expect(a < b && b < c).toBe(true);
  });

  it("keyBefore sorts before the first key, keyAfter after the last", () => {
    const first = keyBetween(null, null);
    expect(keyBefore(first) < first).toBe(true);
    expect(keyAfter(first) > first).toBe(true);
  });

  it("repeated insertion at the same spot keeps order", () => {
    // dragging into the top slot again and again, and between two fixed neighbours
    let top = keyBetween(null, null);
    const lo = top;
    let hi = keyAfter(lo);
    for (let i = 0; i < 50; i++) {
      const next = keyBefore(top);
      expect(next < top).toBe(true);
      top = next;
      const mid = keyBetween(lo, hi);
      expect(lo < mid && mid < hi).toBe(true);
      hi = mid;
    }
  });

  it("keysBetween returns n ordered keys inside the gap", () => {
    const lo = keyBetween(null, null);
    const hi = keyAfter(lo);
    const keys = keysBetween(lo, hi, 5);
    expect(keys).toHaveLength(5);
    expect(sorted(keys)).toEqual(keys);
    expect(new Set(keys).size).toBe(5);
    expect(keys[0]! > lo && keys[4]! < hi).toBe(true);
  });

  it("keysBetween before the first key (rollover onto today's top)", () => {
    const existing = keyBetween(null, null);
    const keys = keysBetween(null, existing, 3);
    expect(sorted([...keys, existing])).toEqual([...keys, existing]);
  });

  it("rejects neighbours given out of order", () => {
    const a = keyBetween(null, null);
    expect(() => keyBetween(keyAfter(a), a)).toThrow();
  });
});

describe("placing an item among items that may share a sort key", () => {
  const item = (id: string, sort_key: string) => ({ id, sort_key });
  /** Ids in display order after placing `moving` at index `at` of `others`. */
  function order(others: { id: string; sort_key: string }[], at: number, moving: string) {
    const { sort_key, rekey } = placeAt(others, at, moving);
    const keys = new Map(rekey.map((r) => [r.id, r.sort_key]));
    return [...others.map((o) => item(o.id, keys.get(o.id) ?? o.sort_key)), item(moving, sort_key)].sort(compareKeyed).map((o) => o.id);
  }

  it("orders equal sort keys by id", () => {
    expect([item("b", "a1"), item("c", "a0"), item("a", "a1")].sort(compareKeyed).map((o) => o.id)).toEqual(["c", "a", "b"]);
  });

  it("lands exactly where dropped, whatever the moving id, when neighbours share a key", () => {
    const others = [item("b", "a0"), item("c", "a0"), item("d", "a0")];
    expect(order(others, 1, "a")).toEqual(["b", "a", "c", "d"]);
    expect(order(others, 2, "z")).toEqual(["b", "c", "z", "d"]);
    expect(order(others, 0, "z")).toEqual(["z", "b", "c", "d"]);
    expect(order(others, 3, "a")).toEqual(["b", "c", "d", "a"]);
  });

  it("re-keys only the tied run, between its distinct neighbours", () => {
    const others = [item("p", "a0"), item("b", "a1"), item("c", "a1"), item("q", "a2")];
    const { rekey } = placeAt(others, 2, "z");
    expect(rekey.map((r) => r.id).sort()).toEqual(["b", "c"]);
    expect(order(others, 2, "z")).toEqual(["p", "b", "z", "c", "q"]);
  });

  it("moves only the dropped item when it can sort between tied neighbours by id, or the keys differ", () => {
    expect(placeAt([item("a", "a0"), item("c", "a0")], 1, "b")).toEqual({ sort_key: "a0", rekey: [] });
    expect(placeAt([item("a", "a0"), item("c", "a1")], 1, "z").rekey).toEqual([]);
    expect(order([item("a", "a0"), item("c", "a1")], 1, "z")).toEqual(["a", "z", "c"]);
  });
});
