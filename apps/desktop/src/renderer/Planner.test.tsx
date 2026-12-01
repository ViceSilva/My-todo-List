// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Todo } from "@todo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bridge, DesktopEvent } from "../shared/api.ts";
import { App } from "./App.tsx";

// The planner views against a fake bridge holding todos in memory. "Today" is Tue 2026-12-01.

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

function fakeBridge(todos: Todo[]) {
  const listeners = new Set<(e: DesktopEvent) => void>();
  const changed = () => listeners.forEach((l) => l({ kind: "changed", source: "local" }));
  const bridge = {
    session: vi.fn(async () => ({ signedIn: true as const, serverUrl: "https://todo.example.com", email: "me@example.com" })),
    todosBetween: vi.fn(async (from: string, to: string) => todos.filter((t) => t.date !== null && t.date >= from && t.date <= to)),
    backlog: vi.fn(async () => todos.filter((t) => t.date === null)),
    categories: vi.fn(async () => [{ id: "c1", name: "Work", color: "#2f6fde", version: 1, field_versions: {}, seq: 1, deleted_at: null }]),
    series: vi.fn(async () => []),
    createTodo: vi.fn(async () => "new-id"),
    editTodo: vi.fn(async () => changed()),
    moveTodo: vi.fn(async () => changed()),
    toggleDone: vi.fn(async (id: string) => {
      const t = todos.find((x) => x.id === id)!;
      t.done = !t.done;
      changed();
    }),
    deleteTodo: vi.fn(async () => changed()),
    onEvent: (l: (e: DesktopEvent) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as Partial<Bridge> as Bridge;
  return bridge;
}

const column = (name: string) => screen.getByRole("region", { name });
const titlesIn = (el: HTMLElement) => within(el).queryAllByRole("listitem").map((li) => li.getAttribute("data-title"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T15:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Planner", () => {
  it("shows this week's days Monday to Sunday with each day's todos in display order", async () => {
    const bridge = fakeBridge([
      todo({ title: "Dentist", start_time: "09:00", sort_key: "a0" }),
      todo({ title: "Write report", sort_key: "a5" }),
      todo({ title: "Call mom", sort_key: "a1" }),
      todo({ title: "Gym", date: "2026-12-06" }),
    ]);
    render(<App api={bridge} />);

    await screen.findByText("Write report");
    const days = screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
    expect(days).toEqual(["Mon, Nov 30", "Tue, Dec 1", "Wed, Dec 2", "Thu, Dec 3", "Fri, Dec 4", "Sat, Dec 5", "Sun, Dec 6", "Backlog"]);
    expect(titlesIn(column("Tue, Dec 1"))).toEqual(["Call mom", "Write report", "Dentist"]);
    expect(titlesIn(column("Sun, Dec 6"))).toEqual(["Gym"]);
    expect(bridge.todosBetween).toHaveBeenLastCalledWith("2026-11-30", "2026-12-06");
  });

  it("arrows move one chunk of the current view, and the view can be switched", async () => {
    const bridge = fakeBridge([]);
    render(<App api={bridge} />);
    await screen.findByRole("region", { name: "Tue, Dec 1" });

    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    await screen.findByRole("region", { name: "Mon, Dec 7" });
    expect(bridge.todosBetween).toHaveBeenLastCalledWith("2026-12-07", "2026-12-13");

    fireEvent.click(screen.getByRole("button", { name: "Workweek" }));
    await vi.waitFor(() => expect(screen.getAllByRole("region")).toHaveLength(6));
    expect(screen.queryByRole("region", { name: "Sat, Dec 12" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    await screen.findByRole("region", { name: "Mon, Nov 23" });
    expect(bridge.todosBetween).toHaveBeenLastCalledWith("2026-11-23", "2026-11-27");

    // The day view starts on the Monday shown, then steps a day at a time.
    fireEvent.click(screen.getByRole("button", { name: "Day" }));
    await screen.findByRole("region", { name: "Mon, Nov 23" });
    fireEvent.click(screen.getByRole("button", { name: "Next day" }));
    await screen.findByRole("region", { name: "Tue, Nov 24" });
    expect(screen.getAllByRole("region")).toHaveLength(2);
  });

  it("clicking a todo toggles done", async () => {
    const t = todo({ title: "Call mom" });
    const bridge = fakeBridge([t]);
    render(<App api={bridge} />);

    fireEvent.click(await screen.findByRole("button", { name: "Call mom" }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Call mom" }).getAttribute("aria-pressed")).toBe("true"));
    expect(bridge.toggleDone).toHaveBeenCalledWith(t.id);
  });

  it("adds a todo at the end of a day's untimed todos, and at the end of the backlog", async () => {
    const bridge = fakeBridge([
      todo({ title: "Untimed", sort_key: "a1" }),
      todo({ title: "Timed", start_time: "08:00", sort_key: "a5" }),
      todo({ title: "Someday", date: null, sort_key: "a3" }),
    ]);
    render(<App api={bridge} />);
    await screen.findByText("Someday");

    const input = within(column("Tue, Dec 1")).getByRole("textbox", { name: "New todo" });
    fireEvent.change(input, { target: { value: "Buy milk" } });
    fireEvent.submit(input);
    await vi.waitFor(() => expect(bridge.createTodo).toHaveBeenCalledTimes(1));
    const [created] = vi.mocked(bridge.createTodo).mock.calls[0]!;
    expect(created).toMatchObject({ title: "Buy milk", date: "2026-12-01" });
    expect(created.sort_key > "a1").toBe(true);
    expect((input as HTMLInputElement).value).toBe("");

    const backlogInput = within(column("Backlog")).getByRole("textbox", { name: "New todo" });
    fireEvent.change(backlogInput, { target: { value: "Learn Go" } });
    fireEvent.submit(backlogInput);
    await vi.waitFor(() => expect(bridge.createTodo).toHaveBeenCalledTimes(2));
    const [inBacklog] = vi.mocked(bridge.createTodo).mock.calls[1]!;
    expect(inBacklog).toMatchObject({ title: "Learn Go", date: null });
    expect(inBacklog.sort_key > "a3").toBe(true);
  });

  it("lists the backlog by manual order, ignoring start time, and collapses it", async () => {
    const bridge = fakeBridge([
      todo({ title: "Later", date: null, start_time: "07:00", sort_key: "a5" }),
      todo({ title: "Sooner", date: null, sort_key: "a1" }),
    ]);
    render(<App api={bridge} />);
    await screen.findByText("Later");
    expect(titlesIn(column("Backlog"))).toEqual(["Sooner", "Later"]);

    const toggle = screen.getByRole("button", { name: /Backlog/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Later")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("Later")).toBeTruthy();
  });
});

describe("TodoEditor", () => {
  const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("edits every field of a one-off todo and sends only what changed", async () => {
    const t = todo({ title: "Write report", description: "Q4", start_time: "10:00" });
    const bridge = fakeBridge([t]);
    render(<App api={bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Write report" }));

    const dialog = screen.getByRole("dialog", { name: "Edit todo" });
    await within(dialog).findByRole("option", { name: "Work" });
    expect(screen.getByLabelText<HTMLSelectElement>("If not done").value).toBe("move_forward");
    change("Title", "Write the report");
    change("Description", "");
    change("Start time", "");
    change("Duration (min)", "45");
    change("Category", "c1");
    change("If not done", "stay");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(bridge.editTodo).toHaveBeenCalledWith(t.id, {
        title: "Write the report",
        description: null,
        start_time: null,
        duration_min: 45,
        category_id: "c1",
        overdue_behavior: "stay",
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not send unchanged fields", async () => {
    const t = todo({ title: "Gym", start_time: "07:00" });
    const bridge = fakeBridge([t]);
    render(<App api={bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Gym" }));
    change("Start time", "07:30");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(bridge.editTodo).toHaveBeenCalledWith(t.id, { start_time: "07:30" }));
  });

  it("shows a series instance's title read-only and its stay default", async () => {
    const t = todo({ title: "Vitamins", series_id: "00000000-0000-4000-8000-ffffffffffff", series_date: "2026-12-01", overdue_behavior: "stay" });
    const bridge = fakeBridge([t]);
    render(<App api={bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Vitamins" }));

    expect(screen.getByLabelText<HTMLInputElement>("Title").readOnly).toBe(true);
    expect(screen.getByLabelText<HTMLSelectElement>("If not done").value).toBe("stay");
    change("Description", "with breakfast");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(bridge.editTodo).toHaveBeenCalledWith(t.id, { description: "with breakfast" }));
  });

  it("deletes the todo, and cancel closes without saving", async () => {
    const t = todo({ title: "Old idea" });
    const bridge = fakeBridge([t]);
    render(<App api={bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Old idea" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit Old idea" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => expect(bridge.deleteTodo).toHaveBeenCalledWith(t.id));
    expect(bridge.editTodo).not.toHaveBeenCalled();
  });
});
