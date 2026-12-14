import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { addDays, today } from "@todo/core";
// The real server, so the tools are tested against the actual conflict rules and series logic.
import { buildApp } from "../../server/src/app.ts";
import { createSession } from "../../server/src/auth.ts";
import { seriesHook } from "../../server/src/series.ts";
import { createUser } from "../../server/src/users.ts";
import { DATABASE_URL, freshDb } from "../../server/src/testDb.ts";
import { createServer } from "./server.ts";
import { TodoClient } from "./todoClient.ts";

describe.skipIf(!DATABASE_URL)("MCP tools against the server", () => {
  let pool: Awaited<ReturnType<typeof freshDb>>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let baseUrl: string;
  let token: string;
  let mcp: Client;

  beforeAll(async () => {
    pool = await freshDb();
    app = await buildApp({ pool, onSeriesOp: seriesHook() });
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE users CASCADE");
    token = await createSession(pool, await createUser(pool, "me@example.com", "pw"), "Claude (MCP)");
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(new TodoClient({ baseUrl, token })).connect(a);
    mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(b);
  });

  /** Calls a tool and parses its JSON answer; throws the tool's error text. */
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    const text = res.content[0]!.text;
    if (res.isError) throw new Error(text);
    return JSON.parse(text) as T;
  }

  const now = today(new Date());

  it("lists every tool the app's actions need", async () => {
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "create_category",
      "create_series",
      "create_todo",
      "delete_category",
      "delete_series",
      "delete_todo",
      "list_backlog",
      "list_categories",
      "list_series",
      "list_todos",
      "move_todo",
      "set_todo_done",
      "update_category",
      "update_series",
      "update_todo",
    ]);
  });

  it("creates todos at the end of their day, in a category given by name", async () => {
    await call("create_category", { name: "Work", color: "#3366cc" });
    const a = await call("create_todo", { title: "Write report", date: now, category: "work" });
    const b = await call("create_todo", { title: "Call bank", date: now });
    const timed = await call("create_todo", { title: "Standup", date: now, start_time: "09:00", duration_min: 15 });
    await call("create_todo", { title: "Someday" });

    const day = await call("list_todos");
    expect(day.today).toBe(now);
    expect(day.todos.map((t: { title: string }) => t.title)).toEqual(["Write report", "Call bank", "Standup"]);
    expect(day.todos[0]).toMatchObject({ id: a.id, category: "Work", done: false });
    expect(timed).toMatchObject({ start_time: "09:00", duration_min: 15 });
    expect(b.category).toBeNull();
    expect((await call("list_backlog")).todos.map((t: { title: string }) => t.title)).toEqual(["Someday"]);
    expect((await call("list_todos", { category: "Work" })).todos).toHaveLength(1);
  });

  it("edits, moves, ticks off and deletes todos", async () => {
    const a = await call("create_todo", { title: "A", date: now });
    const b = await call("create_todo", { title: "B", date: now });
    const c = await call("create_todo", { title: "C" });

    expect(await call("update_todo", { id: a.id, title: "A2", description: "notes" })).toMatchObject({ title: "A2", description: "notes" });
    await call("move_todo", { id: c.id, date: now, before_id: a.id });
    await call("move_todo", { id: b.id, date: addDays(now, 1) });
    expect((await call("list_todos")).todos.map((t: { title: string; date: string }) => `${t.date === now ? "today" : "tomorrow"}:${t.title}`)).toEqual([
      "today:C",
      "today:A2",
      "tomorrow:B",
    ]);

    expect(await call("set_todo_done", { id: a.id, done: true })).toMatchObject({ done: true });
    await call("move_todo", { id: a.id, date: null });
    expect((await call("list_backlog")).todos[0]).toMatchObject({ id: a.id, done: true });

    await call("delete_todo", { id: b.id });
    await expect(call("update_todo", { id: b.id, title: "gone" })).rejects.toThrow(/No todo/);
  });

  it("creates, edits and deletes repeating series", async () => {
    const tomorrow = addDays(now, 1);
    const gym = await call("create_series", { title: "Gym", rule_type: "daily", start_date: tomorrow, start_time: "07:00" });
    expect(gym.repeats).toBe("Every day");

    const week = await call("list_todos", { from: tomorrow, to: addDays(tomorrow, 6) });
    expect(week.todos).toHaveLength(7);
    expect(week.todos.every((t: { title: string; series_id: string }) => t.title === "Gym" && t.series_id === gym.id)).toBe(true);
    await expect(call("update_todo", { id: week.todos[0].id, title: "Run" })).rejects.toThrow(/series/);

    expect(await call("update_series", { id: gym.id, title: "Swim" })).toMatchObject({ title: "Swim" });
    const biweekly = await call("update_series", { id: gym.id, rule_type: "biweekly", weekdays: [3] });
    expect(biweekly).toMatchObject({ rule_type: "biweekly", weekdays: [3], repeats: "Every other Wed" });
    await expect(call("update_series", { id: gym.id, rule_type: "weekdays", weekdays: [] })).rejects.toThrow(/at least one/);

    await call("delete_series", { id: gym.id });
    expect(await call("list_series")).toEqual([]);
    expect((await call("list_todos", { from: tomorrow, to: addDays(tomorrow, 30) })).todos).toEqual([]);
  });

  it("deleting a category leaves its todos uncategorized", async () => {
    const home = await call("create_category", { name: "Home", color: "#00aa00" });
    expect(await call("update_category", { id: home.id, color: "#00bb00" })).toMatchObject({ color: "#00bb00" });
    const t = await call("create_todo", { title: "Laundry", date: now, category: home.id });
    await call("delete_category", { id: home.id });
    expect(await call("list_categories")).toEqual([]);
    expect((await call("list_todos")).todos.find((x: { id: string }) => x.id === t.id).category).toBeNull();
  });

  it("reports bad input as a tool error", async () => {
    await expect(call("create_todo", { title: "x", category: "Nope" })).rejects.toThrow(/No category "Nope"/);
    await expect(call("create_series", { title: "x", rule_type: "monthly", weekdays: [5], start_date: now })).rejects.toThrow(/monthly_ordinal/);
  });
});
