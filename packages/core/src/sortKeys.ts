import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

/**
 * Fractional-index sort keys. Keys compare by code unit (plain `<` in JS,
 * BINARY in SQLite); a Postgres `sort_key` column needs `COLLATE "C"`.
 * `null` means "no neighbour on that side".
 */
export type SortKey = string;

// fractional-indexing returns a wrong key, without throwing, when neighbours are swapped.
function assertOrdered(before: SortKey | null, after: SortKey | null): void {
  if (before !== null && after !== null && before >= after) {
    throw new Error(`sort keys out of order: ${before} >= ${after}`);
  }
}

export function keyBetween(before: SortKey | null, after: SortKey | null): SortKey {
  assertOrdered(before, after);
  return generateKeyBetween(before, after);
}

/** A key that sorts before `first` (top of a column). */
export function keyBefore(first: SortKey | null): SortKey {
  return generateKeyBetween(null, first);
}

/** A key that sorts after `last` (bottom of a column). */
export function keyAfter(last: SortKey | null): SortKey {
  return generateKeyBetween(last, null);
}

/** `n` ordered keys that all sort between `before` and `after`. */
export function keysBetween(before: SortKey | null, after: SortKey | null, n: number): SortKey[] {
  assertOrdered(before, after);
  return generateNKeysBetween(before, after, n);
}
