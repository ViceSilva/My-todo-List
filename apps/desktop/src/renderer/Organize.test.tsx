// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.tsx";
import { SHORTCUTS } from "./shortcuts.ts";
import { fakeBridge, series, todo } from "./testBridge.ts";

// Settings, shortcuts, categories and series against a fake bridge. "Today" is Tue 2026-12-01.

const regions = () => screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T15:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.removeAttribute("data-theme");
});

describe("settings", () => {
  it("reopens on the saved view, date and backlog state, and saves changes", async () => {
    const bridge = fakeBridge([todo({ title: "Someday", date: null })], { settings: { view: "workweek", date: "2026-12-10", backlogOpen: false } });
    render(<App api={bridge} />);

    await screen.findByRole("region", { name: "Mon, Dec 7" });
    expect(regions()).toEqual(["Mon, Dec 7", "Tue, Dec 8", "Wed, Dec 9", "Thu, Dec 10", "Fri, Dec 11", "Backlog"]);
    expect(screen.getByRole("button", { name: /Backlog/ }).getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    await vi.waitFor(() => expect(bridge.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ view: "workweek", date: "2026-12-17" })));
    fireEvent.click(screen.getByRole("button", { name: /Backlog/ }));
    await vi.waitFor(() => expect(bridge.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ backlogOpen: true })));
    fireEvent.click(screen.getByRole("button", { name: "Day" }));
    await vi.waitFor(() => expect(bridge.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ view: "day", date: "2026-12-14" })));
  });
});

describe("categories", () => {
  const openManager = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Categories" }));
    return screen.getByRole("dialog", { name: "Categories" });
  };

  it("creates a color-coded category", async () => {
    const bridge = fakeBridge([]);
    render(<App api={bridge} />);
    const dialog = await openManager();

    fireEvent.change(within(dialog).getByRole("textbox", { name: "New category name" }), { target: { value: "Home" } });
    fireEvent.input(within(dialog).getByLabelText("New category color"), { target: { value: "#e05a2b" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));

    await vi.waitFor(() => expect(bridge.createCategory).toHaveBeenCalledWith({ name: "Home", color: "#e05a2b" }));
    await within(dialog).findByRole("textbox", { name: "Name of Home" });
    expect(within(dialog).getByRole<HTMLInputElement>("textbox", { name: "New category name" }).value).toBe("");
  });

  it("renames and recolors a category", async () => {
    const bridge = fakeBridge([]);
    render(<App api={bridge} />);
    const dialog = await openManager();

    const name = await within(dialog).findByRole("textbox", { name: "Name of Work" });
    fireEvent.change(name, { target: { value: "Job" } });
    fireEvent.blur(name);
    await vi.waitFor(() => expect(bridge.editCategory).toHaveBeenCalledWith("c1", { name: "Job" }));

    fireEvent.change(await within(dialog).findByLabelText("Color of Job"), { target: { value: "#00aa55" } });
    await vi.waitFor(() => expect(bridge.editCategory).toHaveBeenLastCalledWith("c1", { color: "#00aa55" }));
  });

  it("shows each todo's category color, and deleting a category leaves its todos uncategorized", async () => {
    const bridge = fakeBridge([todo({ title: "Report", category_id: "c1" })]);
    render(<App api={bridge} />);
    const report = (await screen.findByText("Report")).closest("li")!;
    await vi.waitFor(() => expect(report.style.getPropertyValue("--cat")).toBe("#2f6fde"));

    const dialog = await openManager();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Delete Work" }));
    await vi.waitFor(() => expect(bridge.deleteCategory).toHaveBeenCalledWith("c1"));
    await vi.waitFor(() => expect(within(dialog).queryByRole("textbox", { name: "Name of Work" })).toBeNull());
    expect(screen.getByText("Report").closest("li")!.style.getPropertyValue("--cat")).toBe("");
  });
});

describe("series", () => {
  const openNew = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Series" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Series" })).getByRole("button", { name: "New series" }));
    return screen.getByRole("dialog", { name: "New series" });
  };
  const set = (dialog: HTMLElement, label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
  const rule = { weekdays: [], monthly_ordinal: null, anchor_week: null };
  const fields = { description: null, start_time: null, duration_min: null, category_id: null, overdue_behavior: "stay" };

  it.each([
    ["daily", (_: HTMLElement) => {}, { rule_type: "daily", ...rule }],
    ["workdays", (_: HTMLElement) => {}, { rule_type: "workdays", ...rule }],
    [
      "weekdays",
      (d: HTMLElement) => ["Mon", "Wed", "Fri"].forEach((day) => fireEvent.click(within(d).getByRole("checkbox", { name: day }))),
      { rule_type: "weekdays", ...rule, weekdays: [1, 3, 5] },
    ],
    // Starting Tue Dec 1, the first Thursday is Dec 3: its week (Nov 30) is week 1.
    ["biweekly", (d: HTMLElement) => set(d, "On", "4"), { rule_type: "biweekly", ...rule, weekdays: [4], anchor_week: "2026-11-30" }],
    [
      "monthly",
      (d: HTMLElement) => (set(d, "Which", "-1"), set(d, "On", "5")),
      { rule_type: "monthly", ...rule, weekdays: [5], monthly_ordinal: -1 },
    ],
  ])("creates a %s series starting today", async (type, fill, expected) => {
    const bridge = fakeBridge([]);
    render(<App api={bridge} />);
    const dialog = await openNew();

    set(dialog, "Title", "Gym");
    set(dialog, "Repeats", type);
    fill(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(bridge.createSeries).toHaveBeenCalledWith({ title: "Gym", start_date: "2026-12-01", ...fields, ...expected }));
    expect(screen.queryByRole("dialog", { name: "New series" })).toBeNull();
  });

  it("anchors biweekly on the week of the first instance, and takes the todo fields", async () => {
    const bridge = fakeBridge([]);
    render(<App api={bridge} />);
    const dialog = await openNew();

    set(dialog, "Title", "Team sync");
    set(dialog, "Repeats", "biweekly");
    set(dialog, "On", "4");
    set(dialog, "Starts", "2026-12-04"); // a Friday: the first Thursday is Dec 10
    set(dialog, "Description", "Room 2");
    set(dialog, "Start time", "10:00");
    set(dialog, "Duration (min)", "30");
    set(dialog, "Category", "c1");
    set(dialog, "If not done", "move_forward");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(bridge.createSeries).toHaveBeenCalledWith({
        title: "Team sync",
        description: "Room 2",
        start_time: "10:00",
        duration_min: 30,
        category_id: "c1",
        overdue_behavior: "move_forward",
        rule_type: "biweekly",
        weekdays: [4],
        monthly_ordinal: null,
        anchor_week: "2026-12-07",
        start_date: "2026-12-04",
      }),
    );
  });

  it("can't save chosen weekdays with no day picked", async () => {
    render(<App api={fakeBridge([])} />);
    const dialog = await openNew();
    set(dialog, "Title", "Gym");
    set(dialog, "Repeats", "weekdays");
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  });

  it("lists series, edits one sending only what changed, and deletes one", async () => {
    const gym = series({ title: "Gym", rule_type: "weekdays", weekdays: [1, 3], start_time: "07:00" });
    const bridge = fakeBridge([], { series: [gym, series({ title: "Vitamins" })] });
    render(<App api={bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "Series" }));
    const list = screen.getByRole("dialog", { name: "Series" });
    await within(list).findByText("Vitamins");
    expect(within(list).getByText("Mon, Wed")).toBeTruthy();

    fireEvent.click(within(list).getByRole("button", { name: "Edit Gym" }));
    const editor = screen.getByRole("dialog", { name: "Edit series" });
    expect(within(editor).getByRole<HTMLInputElement>("checkbox", { name: "Wed" }).checked).toBe(true);
    set(editor, "Title", "Swim");
    fireEvent.click(within(editor).getByRole("checkbox", { name: "Fri" }));
    fireEvent.click(within(editor).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(bridge.editSeries).toHaveBeenCalledWith(gym.id, { title: "Swim", weekdays: [1, 3, 5] }));

    fireEvent.click(within(screen.getByRole("dialog", { name: "Series" })).getByRole("button", { name: "Edit Gym" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Edit series" })).getByRole("button", { name: "Delete series" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete it" }));
    await vi.waitFor(() => expect(bridge.deleteSeries).toHaveBeenCalledWith(gym.id));
    await vi.waitFor(() => expect(within(screen.getByRole("dialog", { name: "Series" })).queryByText("Gym")).toBeNull());
  });
});

describe("category filter", () => {
  it("shows only one category's todos on the days and in the backlog, and remembers the choice", async () => {
    const bridge = fakeBridge([
      todo({ title: "Report", category_id: "c1" }),
      todo({ title: "Groceries" }),
      todo({ title: "Plan Q1", date: null, category_id: "c1" }),
      todo({ title: "Someday", date: null }),
    ]);
    render(<App api={bridge} />);
    await screen.findByText("Groceries");

    fireEvent.change(screen.getByRole("combobox", { name: "Category filter" }), { target: { value: "c1" } });
    await vi.waitFor(() => expect(screen.queryByText("Groceries")).toBeNull());
    expect(screen.getByText("Report")).toBeTruthy();
    expect(screen.getByText("Plan Q1")).toBeTruthy();
    expect(screen.queryByText("Someday")).toBeNull();
    expect(bridge.todosBetween).toHaveBeenLastCalledWith("2026-11-30", "2026-12-06", "c1");
    expect(bridge.backlog).toHaveBeenLastCalledWith("c1");
    expect(bridge.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: "c1" }));

    // The filter holds across views.
    fireEvent.click(screen.getByRole("button", { name: "Day" }));
    await vi.waitFor(() => expect(bridge.todosBetween).toHaveBeenLastCalledWith("2026-12-01", "2026-12-01", "c1"));

    fireEvent.change(screen.getByRole("combobox", { name: "Category filter" }), { target: { value: "" } });
    await screen.findByText("Someday");
    expect(bridge.backlog).toHaveBeenLastCalledWith(undefined);
  });

  it("starts filtered by the saved category, or unfiltered when that category is gone", async () => {
    const kept = fakeBridge([todo({ title: "Report", category_id: "c1" }), todo({ title: "Groceries" })], { settings: { categoryId: "c1" } });
    render(<App api={kept} />);
    await screen.findByText("Report");
    expect(screen.queryByText("Groceries")).toBeNull();
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Category filter" }).value).toBe("c1");
    cleanup();

    const gone = fakeBridge([todo({ title: "Groceries" })], { settings: { categoryId: "deleted" } });
    render(<App api={gone} />);
    await screen.findByText("Groceries");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Category filter" }).value).toBe("");
  });
});

describe("themes", () => {
  it("applies the saved theme at start, and switching it applies and saves it", async () => {
    const bridge = fakeBridge([], { settings: { theme: "dark" } });
    render(<App api={bridge} />);
    const html = document.documentElement;
    await vi.waitFor(() => expect(html.getAttribute("data-theme")).toBe("dark"));

    const picker = await screen.findByRole("combobox", { name: "Theme" });
    fireEvent.change(picker, { target: { value: "light" } });
    expect(html.getAttribute("data-theme")).toBe("light");
    await vi.waitFor(() => expect(bridge.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "light" })));

    fireEvent.change(picker, { target: { value: "system" } });
    expect(html.hasAttribute("data-theme")).toBe(false);
  });
});

describe("keyboard shortcuts", () => {
  const press = (key: string, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}, target: Element = document.body) =>
    fireEvent.keyDown(target, { key, ...mods });

  it("[ and ] step one chunk, Ctrl+[ and Ctrl+] one week in any view, Ctrl+Shift+H back to today", async () => {
    render(<App api={fakeBridge([], { settings: { view: "day" } })} />);
    await screen.findByRole("region", { name: "Tue, Dec 1" });

    press("]");
    await screen.findByRole("region", { name: "Wed, Dec 2" });
    press("[");
    press("[");
    await screen.findByRole("region", { name: "Mon, Nov 30" });
    press("]", { ctrlKey: true });
    await screen.findByRole("region", { name: "Mon, Dec 7" });
    press("[", { ctrlKey: true });
    press("[", { ctrlKey: true });
    await screen.findByRole("region", { name: "Mon, Nov 23" });
    press("H", { ctrlKey: true, shiftKey: true });
    await screen.findByRole("region", { name: "Tue, Dec 1" });

    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    press("]");
    await screen.findByRole("region", { name: "Mon, Dec 7" });
    expect(regions()).toHaveLength(8);
  });

  it("are ignored while typing in a text field or while a dialog is open", async () => {
    render(<App api={fakeBridge([todo({ title: "Gym" })])} />);
    await screen.findByText("Gym");

    press("]", {}, screen.getAllByRole("textbox", { name: "New todo" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Edit Gym" }));
    press("]");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("region", { name: "Tue, Dec 1" })).toBeTruthy();
  });

  it("Ctrl+Shift+? shows the shortcuts help panel; Escape closes it", async () => {
    render(<App api={fakeBridge([])} />);
    await screen.findByRole("region", { name: "Tue, Dec 1" });

    press("?", { ctrlKey: true, shiftKey: true });
    const help = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(help).getByText("Jump back to the chunk containing today")).toBeTruthy();
    expect(within(help).getAllByRole("row")).toHaveLength(SHORTCUTS.length);
    press("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
  });
});
