import { describe, expect, it } from "vitest";
import type { Todo } from "@todo/core";
import { chunkDays, orderBacklog, orderDay, planDrop, stepChunk } from "./planner.ts";

let n = 0;
function todo(over: Partial<Todo>): Todo {
  n++;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    version: 1,
    field_versions: {},
    seq: 1,
    deleted_at: null,
    title: `todo ${n}`,
    description: null,
    start_time: null,
    duration_min: null,
    category_id: null,
    overdue_behavior: "move_forward",
    date: "2026-12-01",
    sort_key: "a0",
    done: false,
    series_id: null,
    series_date: null,
    overridden_fields: [],
    deleted_by: null,
    ...over,
  };
}
const titles = (ts: Todo[]) => ts.map((t) => t.title);

// 2026-12-01 is a Tuesday.

describe("chunkDays", () => {
  it("week shows Monday to Sunday of the week containing the date", () => {
    expect(chunkDays("week", "2026-12-01")).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ]);
  });

  it("workweek shows Monday to Friday, even when the date is a weekend day", () => {
    expect(chunkDays("workweek", "2026-12-06")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  });

  it("day shows just the date", () => {
    expect(chunkDays("day", "2026-12-06")).toEqual(["2026-12-06"]);
  });
});

describe("stepChunk", () => {
  it("moves a week or workweek by one week", () => {
    expect(stepChunk("week", "2026-12-01", 1)).toBe("2026-12-08");
    expect(stepChunk("workweek", "2026-12-01", -1)).toBe("2026-11-24");
  });

  it("moves a day view by one day, across month ends", () => {
    expect(stepChunk("day", "2026-11-30", -1)).toBe("2026-11-29");
    expect(stepChunk("day", "2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("orderDay", () => {
  it("puts untimed todos first by sort_key, then timed todos by start time", () => {
    const day = [
      todo({ title: "late", start_time: "18:00", sort_key: "a0" }),
      todo({ title: "second", sort_key: "a2" }),
      todo({ title: "early", start_time: "08:30", sort_key: "a9" }),
      todo({ title: "first", sort_key: "a1" }),
    ];
    expect(titles(orderDay(day))).toEqual(["first", "second", "early", "late"]);
  });
});

describe("planDrop", () => {
  /** The target column after applying the planned move, as titles in display order. */
  function after(moving: Todo, column: Todo[], target: { date: string | null; before: Todo | null }) {
    const move = planDrop(moving, target, column);
    if (!move) return null;
    const { rekey, ...to } = move;
    const moved = { ...moving, ...to };
    const keys = new Map(rekey.map((r) => [r.id, r.sort_key]));
    const rest = column.filter((t) => t.id !== moving.id).map((t) => ({ ...t, sort_key: keys.get(t.id) ?? t.sort_key }));
    return titles(target.date === null ? orderBacklog([...rest, moved]) : orderDay([...rest, moved]));
  }

  const day = () => {
    const a = todo({ title: "A", sort_key: "a1" });
    const b = todo({ title: "B", sort_key: "a2" });
    const c = todo({ title: "C", sort_key: "a3" });
    const t9 = todo({ title: "9:00", start_time: "09:00", sort_key: "a0" });
    return { a, b, c, t9, column: [a, b, c, t9] };
  };

  it("reorders an untimed todo above the todo it is dropped on", () => {
    const { a, c, column } = day();
    expect(after(c, column, { date: "2026-12-01", before: a })).toEqual(["C", "A", "B", "9:00"]);
    expect(after(a, column, { date: "2026-12-01", before: c })).toEqual(["B", "A", "C", "9:00"]);
  });

  it("puts a todo dropped on the column or on a timed todo at the end of the untimed todos", () => {
    const { a, t9, column } = day();
    expect(after(a, column, { date: "2026-12-01", before: null })).toEqual(["B", "C", "A", "9:00"]);
    expect(after(a, column, { date: "2026-12-01", before: t9 })).toEqual(["B", "C", "A", "9:00"]);
  });

  it("does nothing when the todo lands where it already is", () => {
    const { a, b, column } = day();
    expect(planDrop(a, { date: "2026-12-01", before: b }, column)).toBeNull();
    expect(planDrop(a, { date: "2026-12-01", before: a }, column)).toBeNull();
  });

  it("does not reorder a timed todo within its day", () => {
    const { a, t9, column } = day();
    expect(planDrop(t9, { date: "2026-12-01", before: a }, column)).toBeNull();
  });

  it("moves a todo to another day, timed ones included", () => {
    const { b, t9 } = day();
    const other = [todo({ title: "X", date: "2026-12-02", sort_key: "a5" })];
    expect(planDrop(t9, { date: "2026-12-02", before: other[0]! }, other)).toMatchObject({ date: "2026-12-02" });
    expect(after(b, other, { date: "2026-12-02", before: other[0]! })).toEqual(["B", "X"]);
  });

  it("moves a todo into the backlog, where start time is ignored and every todo is ordered by hand", () => {
    const { b } = day();
    const p = todo({ title: "P", date: null, start_time: "07:00", sort_key: "a1" });
    const q = todo({ title: "Q", date: null, sort_key: "a4" });
    expect(planDrop(b, { date: null, before: q }, [p, q])).toMatchObject({ date: null });
    expect(after(b, [p, q], { date: null, before: q })).toEqual(["P", "B", "Q"]);
    expect(after(p, [p, q], { date: null, before: null })).toEqual(["Q", "P"]);
  });

  // Equal keys happen: two offline devices each add a todo to an empty day, or a series
  // instance lands at the end of a day where a todo was just added.
  describe("when todos share a sort key", () => {
    const tied = () => {
      const a = todo({ title: "A", sort_key: "a1" });
      const b = todo({ title: "B", sort_key: "a1" });
      const c = todo({ title: "C", sort_key: "a1" });
      return { a, b, c, column: [c, a, b] };
    };

    it("orders them by id, the same way every time", () => {
      const { column } = tied();
      expect(titles(orderDay(column))).toEqual(["A", "B", "C"]);
      expect(titles(orderBacklog(column.map((t) => ({ ...t, date: null }))))).toEqual(["A", "B", "C"]);
    });

    it("drops a todo exactly where it was dropped, re-keying the tied todos when needed", () => {
      const { a, b, c, column } = tied();
      expect(after(c, column, { date: "2026-12-01", before: b })).toEqual(["A", "C", "B"]);
      expect(after(a, column, { date: "2026-12-01", before: c })).toEqual(["B", "A", "C"]);
      expect(after(a, column, { date: "2026-12-01", before: null })).toEqual(["B", "C", "A"]);
      const x = todo({ title: "X", date: "2026-12-02", sort_key: "a1" });
      expect(after(x, column, { date: "2026-12-01", before: b })).toEqual(["A", "X", "B", "C"]);
    });

    it("re-keys nothing else when the keys around the drop differ", () => {
      const { a, column } = tied();
      expect(planDrop(a, { date: "2026-12-01", before: null }, column)!.rekey).toEqual([]);
    });
  });
});
