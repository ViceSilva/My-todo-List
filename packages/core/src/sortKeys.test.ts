import { describe, expect, it } from "vitest";
import { keyAfter, keyBefore, keyBetween, keysBetween } from "./sortKeys.ts";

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
