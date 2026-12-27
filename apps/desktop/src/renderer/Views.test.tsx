// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.tsx";
import { category, fakeBridge, todo, WORK } from "./testBridge.ts";

// "Today" is Tue 2026-12-01.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T15:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const HOME = category({ id: "c2", name: "Home", color: "#1f9d55" });
const SPORT = category({ id: "c3", name: "Sports", color: "#d4a10f" });
const categories = [WORK, HOME, SPORT];
const todos = () => [
  todo({ title: "Report", category_id: "c1" }),
  todo({ title: "Laundry", category_id: "c2" }),
  todo({ title: "Run", category_id: "c3", date: null }),
  todo({ title: "Loose" }),
];
const personal = { id: "v1", name: "Personal", categoryIds: ["c2", "c3"], uncategorized: false };
const tab = (name: string) => within(screen.getByRole("group", { name: "Views" })).getByRole("button", { name });

describe("views", () => {
  it("creates one, shows only its categories, and All brings the rest back", async () => {
    const bridge = fakeBridge(todos(), { categories });
    render(<App api={bridge} />);
    await screen.findByText("Report");

    fireEvent.click(tab("+ New view"));
    fireEvent.change(screen.getByRole("textbox", { name: "View name" }), { target: { value: "Personal" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Home" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Sports" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(screen.queryByText("Report")).toBeNull());
    expect(screen.queryByText("Loose")).toBeNull();
    expect(screen.getByText("Laundry")).toBeTruthy();
    expect(screen.getByText("Run")).toBeTruthy();
    expect(bridge.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ views: [expect.objectContaining({ name: "Personal", categoryIds: ["c2", "c3"] })] }));

    fireEvent.click(tab("All"));
    expect(screen.getByText("Report")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "1", code: "Digit1", altKey: true });
    expect(screen.queryByText("Report")).toBeNull();
  });

  it("gives a todo added in a view its first category", async () => {
    const bridge = fakeBridge(todos(), { categories, settings: { views: [personal], viewId: "v1" } });
    render(<App api={bridge} />);
    await screen.findByText("Laundry");
    const input = within(screen.getByRole("region", { name: "Tue, Dec 1" })).getByRole("textbox", { name: "New todo" });
    fireEvent.change(input, { target: { value: "Dishes" } });
    fireEvent.submit(input.closest("form")!);
    await vi.waitFor(() => expect(bridge.createTodo).toHaveBeenCalledWith(expect.objectContaining({ title: "Dishes", category_id: "c2" })));
  });

  it("deletes a view only on the second click", async () => {
    const bridge = fakeBridge(todos(), { categories, settings: { views: [personal], viewId: "v1" } });
    render(<App api={bridge} />);
    await screen.findByText("Laundry");

    fireEvent.doubleClick(tab("Personal"));
    fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
    fireEvent.click(screen.getByRole("button", { name: "Really delete view?" }));
    await screen.findByText("Report");
    expect(bridge.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ views: [], viewId: null }));
  });
});
