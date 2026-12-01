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

/** Anything with a manual position: a todo, in practice. */
export interface Keyed {
  id: string;
  sort_key: SortKey;
}

/**
 * THE manual order: by sort key, then by id. Keys can be equal (two offline devices each add
 * to the end of an empty day), so every ordering (UI, SQL `ORDER BY sort_key, id`) must use
 * the same tiebreak, by code unit.
 */
export function compareKeyed(a: Keyed, b: Keyed): number {
  if (a.sort_key !== b.sort_key) return a.sort_key < b.sort_key ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The key that puts `movingId` at index `at` of `others` (ordered by `compareKeyed`, without
 * the moving item). When the neighbours share a key and the id tiebreak can't put the moving
 * item between them, the run of items with that key is re-keyed too (`rekey`), spread with
 * the moving item between the nearest distinct keys around it.
 */
export function placeAt(others: Keyed[], at: number, movingId: string): { sort_key: SortKey; rekey: Keyed[] } {
  const prev = others[at - 1];
  const next = others[at];
  if (!prev || !next || prev.sort_key !== next.sort_key) {
    return { sort_key: keyBetween(prev?.sort_key ?? null, next?.sort_key ?? null), rekey: [] };
  }
  const tied = prev.sort_key;
  if (prev.id < movingId && movingId < next.id) return { sort_key: tied, rekey: [] };

  let lo = at - 1;
  while (lo > 0 && others[lo - 1]!.sort_key === tied) lo--;
  let hi = at;
  while (hi < others.length - 1 && others[hi + 1]!.sort_key === tied) hi++;
  const run = others.slice(lo, hi + 1).map((o) => o.id);
  run.splice(at - lo, 0, movingId);
  const keys = keysBetween(others[lo - 1]?.sort_key ?? null, others[hi + 1]?.sort_key ?? null, run.length);
  const rekey = run.map((id, i) => ({ id, sort_key: keys[i]! })).filter((r) => r.id !== movingId);
  return { sort_key: keys[at - lo]!, rekey };
}
