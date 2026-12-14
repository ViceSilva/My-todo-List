import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  Category,
  LocalDateSchema,
  OverdueBehavior,
  RuleType,
  Series,
  TimeOfDay,
  Todo,
  addDays,
  biweeklyAnchor,
  type LocalDate,
} from "@todo/core";
import type { TodoClient } from "./todoClient.ts";

// The planner's actions as MCP tools: everything the desktop app can do with todos,
// categories and repeating series. Tools speak in plain fields; ids come from the list tools.

const Id = z.uuid();
const date = LocalDateSchema.describe("Calendar date YYYY-MM-DD");
const nullableDate = date.nullable().describe("Calendar date YYYY-MM-DD, or null for the backlog (no date)");
/** A category given by id or by name (case-insensitive); null = uncategorized. */
const categoryRef = z.string().min(1).nullable().describe("Category id or exact name; null for none");

const todoFields = {
  description: Todo.shape.description.optional().describe("Notes; null clears them"),
  start_time: TimeOfDay.nullable().optional().describe("Start time HH:MM (24-hour); null for an untimed todo"),
  duration_min: Todo.shape.duration_min.optional().describe("Duration in minutes; null for none"),
  category: categoryRef.optional(),
  overdue_behavior: OverdueBehavior.optional().describe(
    "If left undone past its date: move_forward rolls it to today each night, stay keeps it on its date",
  ),
};

const Weekdays = z.array(z.number().int().min(1).max(7)).describe("ISO weekdays: 1 = Monday … 7 = Sunday");
const ruleFields = {
  rule_type: RuleType.describe(
    "daily; workdays (Mon–Fri); weekdays (the chosen weekdays); biweekly (every other week on one weekday); monthly (the Nth or last given weekday of each month)",
  ),
  weekdays: Weekdays.optional().describe("weekdays: one or more days; biweekly and monthly: exactly one day. ISO: 1 = Monday … 7 = Sunday"),
  monthly_ordinal: Series.shape.monthly_ordinal.optional().describe("monthly only: 1–4, or -1 for the last such weekday"),
  start_date: date.describe("First date the series can produce, YYYY-MM-DD"),
};

export function createServer(client: TodoClient): McpServer {
  const server = new McpServer(
    { name: "todo", version: "0.1.0" },
    {
      instructions:
        "A weekly todo planner. Todos sit on a date or in the backlog (date null). Repeating todos are series: the server " +
        "generates their instances four weeks ahead. Dates are in America/Santiago; list tools report today's date. " +
        "Within a day, untimed todos keep a manual order and timed todos follow by start time.",
    },
  );

  const tool = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
    annotations: { readOnlyHint?: boolean; destructiveHint?: boolean } = {},
  ) =>
    server.registerTool(name, { description, inputSchema, annotations }, (async (args: z.infer<z.ZodObject<S>>): Promise<CallToolResult> => {
      try {
        const result = await run(args);
        return { content: [{ type: "text", text: JSON.stringify(result ?? { ok: true }, null, 1) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }) as never);
  const read = { readOnlyHint: true };
  const destructive = { destructiveHint: true };

  /** A category id from an id or a name; undefined stays undefined (no change). */
  const resolveCategory = (ref: string | null | undefined): string | null | undefined => {
    if (ref === undefined || ref === null) return ref;
    const cats = client.categories();
    const hit = cats.find((c) => c.id === ref) ?? cats.find((c) => c.name.toLowerCase() === ref.toLowerCase());
    if (!hit) throw new Error(`No category "${ref}". Categories: ${cats.map((c) => c.name).join(", ") || "none"}.`);
    return hit.id;
  };

  const showTodo = (t: Todo) => {
    const cat = t.category_id ? client.categories().find((c) => c.id === t.category_id) : undefined;
    return {
      id: t.id,
      title: t.title,
      date: t.date,
      done: t.done,
      start_time: t.start_time,
      duration_min: t.duration_min,
      description: t.description,
      category: cat?.name ?? null,
      overdue_behavior: t.overdue_behavior,
      series_id: t.series_id,
    };
  };
  const showCategory = (c: Category) => ({ id: c.id, name: c.name, color: c.color });
  const showSeries = (s: Series) => ({
    id: s.id,
    title: s.title,
    repeats: describeRule(s),
    rule_type: s.rule_type,
    weekdays: s.weekdays,
    monthly_ordinal: s.monthly_ordinal,
    start_date: s.start_date,
    start_time: s.start_time,
    duration_min: s.duration_min,
    description: s.description,
    category: client.categories().find((c) => c.id === s.category_id)?.name ?? null,
    overdue_behavior: s.overdue_behavior,
  });

  // ---- Reads -----------------------------------------------------------------------

  tool(
    "list_todos",
    "Todos dated from..to (default: today through 6 days later), in the order each day column shows them. Also returns today's date.",
    { from: date.optional(), to: date.optional(), category: z.string().optional().describe("Only this category (id or name)") },
    async ({ from, to, category }) => {
      await client.refresh();
      const start = from ?? client.today();
      const end = to ?? addDays(start, 6);
      const cat = resolveCategory(category) ?? undefined;
      return { today: client.today(), from: start, to: end, todos: client.todosBetween(start, end, cat).map(showTodo) };
    },
    read,
  );

  tool(
    "list_backlog",
    "Undated todos in the backlog, in manual order.",
    { category: z.string().optional().describe("Only this category (id or name)") },
    async ({ category }) => {
      await client.refresh();
      return { today: client.today(), todos: client.backlog(resolveCategory(category) ?? undefined).map(showTodo) };
    },
    read,
  );

  tool("list_categories", "Every category.", {}, async () => {
    await client.refresh();
    return client.categories().map(showCategory);
  }, read);

  tool("list_series", "Every repeating series and its rule.", {}, async () => {
    await client.refresh();
    return client.series().map(showSeries);
  }, read);

  // ---- Todos -----------------------------------------------------------------------

  tool(
    "create_todo",
    "Adds a todo at the end of its day, or to the backlog when date is null or omitted. Returns the new todo.",
    { title: Todo.shape.title, date: nullableDate.optional(), ...todoFields },
    async ({ category, date, ...rest }) => {
      await client.refresh();
      const category_id = resolveCategory(category);
      return showTodo(await client.createTodo({ ...rest, date: date ?? null, ...(category_id !== undefined ? { category_id } : {}) }));
    },
  );

  tool(
    "update_todo",
    "Changes a todo's fields; only the fields given change. A series instance can't be renamed (rename the series). " +
      "To change its date or position use move_todo; to tick it off use set_todo_done.",
    { id: Id, title: Todo.shape.title.optional(), ...todoFields },
    async ({ id, category, ...rest }) => {
      await client.refresh();
      const category_id = resolveCategory(category);
      return showTodo(await client.editTodo(id, { ...rest, ...(category_id !== undefined ? { category_id } : {}) }));
    },
  );

  tool(
    "move_todo",
    "Moves a todo to another date or the backlog (date null), above before_id or at the end of that column, like drag and drop. " +
      "Timed todos are placed by start time within a day.",
    { id: Id, date: nullableDate, before_id: Id.optional().describe("Put it above this todo, which must be in the target column") },
    async ({ id, date, before_id }) => showTodo(await client.moveTodo(id, { date, beforeId: before_id ?? null })),
  );

  tool(
    "set_todo_done",
    "Marks a todo done or not done.",
    { id: Id, done: z.boolean() },
    async ({ id, done }) => showTodo(await client.setDone(id, done)),
  );

  tool(
    "delete_todo",
    "Deletes a todo. Deleting a series instance removes only that date; the series won't bring it back.",
    { id: Id },
    async ({ id }) => client.deleteTodo(id),
    destructive,
  );

  // ---- Categories ------------------------------------------------------------------

  const Color = Category.shape.color.describe("Hex color #RRGGBB");
  tool("create_category", "Adds a category.", { name: Category.shape.name, color: Color }, async (f) =>
    showCategory(await client.createCategory(f)),
  );
  tool(
    "update_category",
    "Renames or recolors a category.",
    { id: Id, name: Category.shape.name.optional(), color: Color.optional() },
    async ({ id, ...f }) => showCategory(await client.editCategory(id, f)),
  );
  tool(
    "delete_category",
    "Deletes a category; its todos and series become uncategorized.",
    { id: Id },
    async ({ id }) => client.deleteCategory(id),
    destructive,
  );

  // ---- Series ----------------------------------------------------------------------

  tool(
    "create_series",
    "Creates a repeating todo. The server adds its instances up to four weeks ahead; they show in list_todos.",
    { title: Series.shape.title, ...ruleFields, ...todoFields },
    async ({ category, rule_type, weekdays, monthly_ordinal, start_date, ...rest }) => {
      await client.refresh();
      const category_id = resolveCategory(category);
      const rule = normalizeRule({ rule_type, weekdays: weekdays ?? [], monthly_ordinal: monthly_ordinal ?? null, start_date }, null);
      return showSeries(await client.createSeries({ ...rest, ...rule, start_date, ...(category_id !== undefined ? { category_id } : {}) }));
    },
  );

  tool(
    "update_series",
    "Changes a series; only the fields given change. Renaming retitles every instance. Other fields apply to instances from " +
      "tomorrow on that weren't edited by hand. A rule change re-plans instances from tomorrow on.",
    {
      id: Id,
      title: Series.shape.title.optional(),
      rule_type: ruleFields.rule_type.optional(),
      weekdays: ruleFields.weekdays,
      monthly_ordinal: ruleFields.monthly_ordinal,
      start_date: ruleFields.start_date.optional(),
      ...todoFields,
    },
    async ({ id, category, rule_type, weekdays, monthly_ordinal, start_date, ...rest }) => {
      await client.refresh();
      const current = client.series().find((s) => s.id === id);
      if (!current) throw new Error(`No series with id ${id}.`);
      const category_id = resolveCategory(category);
      const fields: Record<string, unknown> = { ...rest, ...(category_id !== undefined ? { category_id } : {}) };
      if (rule_type !== undefined || weekdays !== undefined || monthly_ordinal !== undefined || start_date !== undefined) {
        const rule = normalizeRule(
          {
            rule_type: rule_type ?? current.rule_type,
            weekdays: weekdays ?? current.weekdays,
            monthly_ordinal: monthly_ordinal !== undefined ? monthly_ordinal : current.monthly_ordinal,
            start_date: start_date ?? current.start_date,
          },
          current,
        );
        for (const [k, v] of Object.entries({ ...rule, start_date: start_date ?? current.start_date })) {
          if (JSON.stringify(v) !== JSON.stringify(current[k as keyof Series])) fields[k] = v;
        }
      }
      return showSeries(await client.editSeries(id, fields));
    },
  );

  tool(
    "delete_series",
    "Deletes a series and its unfinished instances from today on (and any in the backlog). Done and past instances stay.",
    { id: Id },
    async ({ id }) => client.deleteSeries(id),
    destructive,
  );

  return server;
}

type RuleInput = { rule_type: RuleType; weekdays: number[]; monthly_ordinal: Series["monthly_ordinal"]; start_date: LocalDate };

/**
 * The stored rule fields for a rule, as the series editor builds them: weekdays only where the
 * rule uses them, and a biweekly anchor computed from the start date (kept when the biweekly
 * day and start date are unchanged, so the series stays on its weeks).
 */
export function normalizeRule(r: RuleInput, original: Series | null) {
  const days = [...new Set(r.weekdays)].sort();
  const single = r.rule_type === "biweekly" || r.rule_type === "monthly";
  if (r.rule_type === "weekdays" && days.length === 0) throw new Error("rule_type weekdays needs at least one weekday.");
  if (single && days.length !== 1) throw new Error(`rule_type ${r.rule_type} needs exactly one weekday.`);
  if (r.rule_type === "monthly" && r.monthly_ordinal === null) throw new Error("rule_type monthly needs monthly_ordinal (1–4 or -1).");
  const sameBiweekly =
    original?.rule_type === "biweekly" && r.rule_type === "biweekly" && original.weekdays[0] === days[0] && original.start_date === r.start_date;
  return {
    rule_type: r.rule_type,
    weekdays: r.rule_type === "weekdays" || single ? days : [],
    monthly_ordinal: r.rule_type === "monthly" ? r.monthly_ordinal : null,
    anchor_week: r.rule_type !== "biweekly" ? null : sameBiweekly ? original.anchor_week : biweeklyAnchor(r.start_date, days[0]!),
  };
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const ORD: Record<string, string> = { "1": "1st", "2": "2nd", "3": "3rd", "4": "4th", "-1": "Last" };

function describeRule(s: Series): string {
  const day = (n: number | undefined) => (n ? DAYS[n - 1] : "?");
  switch (s.rule_type) {
    case "daily":
      return "Every day";
    case "workdays":
      return "Mon–Fri";
    case "weekdays":
      return s.weekdays.map(day).join(", ");
    case "biweekly":
      return `Every other ${day(s.weekdays[0])}`;
    case "monthly":
      return `${ORD[String(s.monthly_ordinal)] ?? "?"} ${day(s.weekdays[0])} of the month`;
  }
}
