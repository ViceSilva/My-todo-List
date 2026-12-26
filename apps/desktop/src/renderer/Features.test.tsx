// @vitest-environment jsdom
import type { Todo } from "@todo/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.tsx";
import { fakeBridge, todo } from "./testBridge.ts";

// Undo, keyboard and search against a fake bridge. "Today" is Tue 2026-12-01.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T15:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const press = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });
const day = (name: string) => screen.getByRole("region", { name });

describe("undo", () => {
  it("brings back a deleted todo with its fields", async () => {
    const todos = [todo({ title: "Report", start_time: "09:00", category_id: "c1" })];
    const bridge = fakeBridge(todos);
    render(<App api={bridge} />);
    (await screen.findByText("Report")).closest("button")!.focus();

    press("Delete");
    await vi.waitFor(() => expect(bridge.deleteTodo).toHaveBeenCalledWith(todos[0]!.id));
    press("z", { ctrlKey: true });
    await vi.waitFor(() => expect(bridge.createTodo).toHaveBeenCalledWith(expect.objectContaining({ title: "Report", start_time: "09:00", category_id: "c1", date: "2026-12-01" })));
  });

  it("says so when there is nothing to undo", async () => {
    render(<App api={fakeBridge([])} />);
    await screen.findByRole("region", { name: "Tue, Dec 1" });
    press("z", { ctrlKey: true });
    await screen.findByText("Nothing to undo");
  });
});

describe("keyboard", () => {
  it("marks done and sends to tomorrow or the backlog", async () => {
    const todos: Todo[] = [todo({ title: "Report" })];
    const bridge = fakeBridge(todos);
    render(<App api={bridge} />);
    (await screen.findByText("Report")).closest("button")!.focus();

    press("x");
    await vi.waitFor(() => expect(bridge.toggleDone).toHaveBeenCalledWith(todos[0]!.id));
    press("m");
    await vi.waitFor(() => expect(bridge.moveTodo).toHaveBeenLastCalledWith(todos[0]!.id, expect.objectContaining({ date: "2026-12-02" })));
    press("b");
    await vi.waitFor(() => expect(bridge.moveTodo).toHaveBeenLastCalledWith(todos[0]!.id, expect.objectContaining({ date: null })));
  });

  it("switches views with number keys", async () => {
    render(<App api={fakeBridge([])} />);
    await screen.findByRole("region", { name: "Tue, Dec 1" });
    press("3");
    await vi.waitFor(() => expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Tue, Dec 1", "Backlog"]));
  });
});

describe("quick add", () => {
  it("files a todo on the day, time and category its marks name", async () => {
    const bridge = fakeBridge([]);
    render(<App api={bridge} />);
    await screen.findByRole("region", { name: "Tue, Dec 1" });
    await vi.waitFor(() => expect(bridge.categories).toHaveBeenCalled());

    const input = within(day("Tue, Dec 1")).getByRole("textbox", { name: "New todo" });
    fireEvent.change(input, { target: { value: "Gym @7:30 #work >fri" } });
    await screen.findByText(/Fri, Dec 4/, { selector: ".quick-hint, .quick-hint *" });
    fireEvent.submit(input.closest("form")!);
    await vi.waitFor(() => expect(bridge.createTodo).toHaveBeenCalledWith(expect.objectContaining({ title: "Gym", start_time: "07:30", category_id: "c1", date: "2026-12-04" })));
  });
});

describe("search", () => {
  it("finds a todo in another week from anywhere", async () => {
    const bridge = fakeBridge([todo({ title: "Renew passport", date: "2027-02-10" })]);
    render(<App api={bridge} />);
    await screen.findByRole("region", { name: "Tue, Dec 1" });
    press("k", { ctrlKey: true });
    fireEvent.change(document.activeElement!, { target: { value: "passp" } });
    await screen.findByText("Renew passport");
    press("Enter");
    await screen.findByRole("region", { name: "Wed, Feb 10" });
  });
});
