import { describe, expect, it } from "vitest";
import { Category, Series, Todo } from "./schemas.ts";

const sync = {
  version: 3,
  field_versions: { title: { version: 1, by: "server" }, done: { version: 3, by: "server" } },
  seq: 42,
  deleted_at: null,
};

const oneOffTodo = {
  id: "3f1c2b8e-6f1a-4c3e-9a51-2d7b0e4f9c10",
  ...sync,
  title: "Buy milk",
  description: null,
  start_time: null,
  duration_min: null,
  category_id: null,
  overdue_behavior: "move_forward",
  date: "2026-11-30",
  sort_key: "a0",
  done: false,
  series_id: null,
  series_date: null,
  overridden_fields: [],
  deleted_by: null,
};

describe("Todo", () => {
  it("accepts a one-off todo with the data-model field names", () => {
    expect(Todo.parse(oneOffTodo)).toEqual(oneOffTodo);
  });

  it("accepts a backlog series instance with overrides and a timed slot", () => {
    const instance = {
      ...oneOffTodo,
      date: null,
      start_time: "07:30",
      duration_min: 45,
      overdue_behavior: "stay",
      series_id: "9b2e7d4a-1c3f-4e5a-8b6c-7d8e9f0a1b2c",
      series_date: "2026-12-02",
      overridden_fields: ["date", "start_time"],
    };
    expect(Todo.parse(instance)).toEqual(instance);
  });

  it("rejects an empty title, a bad date and an unknown overridden field", () => {
    expect(Todo.safeParse({ ...oneOffTodo, title: "" }).success).toBe(false);
    expect(Todo.safeParse({ ...oneOffTodo, date: "2026-11-31" }).success).toBe(false);
    expect(Todo.safeParse({ ...oneOffTodo, start_time: "25:00" }).success).toBe(false);
    expect(Todo.safeParse({ ...oneOffTodo, overridden_fields: ["title"] }).success).toBe(false);
  });

  it("records who deleted a tombstoned instance", () => {
    const t = { ...oneOffTodo, deleted_at: "2026-11-30T12:00:00.000Z", deleted_by: "user" };
    expect(Todo.parse(t).deleted_by).toBe("user");
    expect(Todo.safeParse({ ...t, deleted_by: "someone" }).success).toBe(false);
  });
});

describe("Category", () => {
  it("accepts name and color with sync columns", () => {
    const c = { id: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e", ...sync, name: "Work", color: "#3366ff" };
    expect(Category.parse(c)).toEqual(c);
    expect(Category.safeParse({ ...c, color: "blue" }).success).toBe(false);
  });
});

describe("Series", () => {
  const series = {
    id: "9b2e7d4a-1c3f-4e5a-8b6c-7d8e9f0a1b2c",
    ...sync,
    title: "Gym",
    description: null,
    start_time: null,
    duration_min: null,
    category_id: null,
    overdue_behavior: "stay",
    rule_type: "weekdays",
    weekdays: [1, 3, 5],
    monthly_ordinal: null,
    anchor_week: null,
    start_date: "2026-11-30",
    generated_until: null,
  };

  it("accepts a chosen-weekdays series", () => {
    expect(Series.parse(series)).toEqual(series);
  });

  it("defaults overdue_behavior to stay", () => {
    const { overdue_behavior: _, ...rest } = series;
    expect(Series.parse(rest).overdue_behavior).toBe("stay");
  });

  it("accepts monthly ordinals 1-4 and -1 (last) only", () => {
    const monthly = { ...series, rule_type: "monthly", weekdays: [4], monthly_ordinal: -1 };
    expect(Series.safeParse(monthly).success).toBe(true);
    expect(Series.safeParse({ ...monthly, monthly_ordinal: 5 }).success).toBe(false);
    expect(Series.safeParse({ ...monthly, monthly_ordinal: 0 }).success).toBe(false);
  });

  it("rejects more than seven weekdays", () => {
    expect(Series.safeParse({ ...series, weekdays: [1, 2, 3, 4, 5, 6, 7] }).success).toBe(true);
    expect(Series.safeParse({ ...series, weekdays: Array(8).fill(1) }).success).toBe(false);
    expect(Series.safeParse({ ...series, weekdays: Array(500_000).fill(1) }).success).toBe(false);
  });

  it("rejects weekdays outside 1 (Mon) to 7 (Sun) and unknown rule types", () => {
    expect(Series.safeParse({ ...series, weekdays: [0] }).success).toBe(false);
    expect(Series.safeParse({ ...series, rule_type: "yearly" }).success).toBe(false);
  });
});
