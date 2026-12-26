import { describe, expect, it } from "vitest";
import type { Category, Todo } from "@todo/core";
import { exportText } from "./exportData.ts";

const t = (over: Partial<Todo>) => ({ title: "x", done: false, start_time: null, category_id: null, description: null, date: null, ...over }) as Todo;

describe("exportText", () => {
  it("writes markdown by day, backlog last", () => {
    const text = exportText(
      "markdown",
      {
        todos: [t({ title: "Someday" }), t({ title: "Gym", date: "2026-12-01", done: true, start_time: "07:00", category_id: "c" })],
        categories: [{ id: "c", name: "Health" } as Category],
        series: [],
      },
      new Date("2026-12-01T00:00:00Z"),
    );
    expect(text).toBe("# Todo\n\n## 2026-12-01\n\n- [x] 07:00 Gym #Health\n\n## Backlog\n\n- [ ] Someday\n");
  });

  it("writes everything as JSON", () => {
    const data = { todos: [t({})], categories: [], series: [] };
    expect(JSON.parse(exportText("json", data, new Date(0)))).toMatchObject(data);
  });
});
