import { describe, expect, it } from "vitest";
import { parseQuickAdd, splitLines } from "./quickAdd.ts";
import { category } from "./testBridge.ts";

// "Today" is Wed 2026-12-23.
const NOW = "2026-12-23";
const cats = [category({ id: "c1", name: "Work" }), category({ id: "c2", name: "Side project" })];
const parse = (text: string) => parseQuickAdd(text, cats, NOW);

describe("parseQuickAdd", () => {
  it("leaves ordinary text alone", () => {
    expect(parse("Run 5km at 7, issue #42 > 3")).toEqual({ title: "Run 5km at 7, issue #42 > 3" });
  });

  it("reads time, duration, category and day", () => {
    expect(parse("Gym @7:30 ~1h30 #side >fri")).toEqual({ title: "Gym", start_time: "07:30", duration_min: 90, category_id: "c2", date: "2026-12-25" });
    expect(parse("Call @5pm ~45m")).toEqual({ title: "Call", start_time: "17:00", duration_min: 45 });
  });

  it("understands day words in English and Spanish", () => {
    const day = (mark: string) => parse(`x ${mark}`).date;
    expect(day(">today")).toBe(NOW);
    expect(day(">mañana")).toBe("2026-12-24");
    expect(day(">lunes")).toBe("2026-12-28");
    expect(day(">wed")).toBe("2026-12-30");
    expect(day(">next")).toBe("2026-12-28");
    expect(day(">+2w")).toBe("2027-01-06");
    expect(day(">25/12")).toBe("2026-12-25");
    expect(day(">1/2")).toBe("2027-02-01");
    expect(day(">backlog")).toBeNull();
  });

  it("keeps text that only looks like a mark", () => {
    expect(parse("Pay @99 >31/2 #nope")).toEqual({ title: "Pay @99 >31/2 #nope" });
    expect(parse("@9:00")).toEqual({ title: "@9:00" });
  });
});

describe("splitLines", () => {
  it("drops bullets, numbers, checkboxes and blank lines", () => {
    expect(splitLines("- [ ] one\n\n* two\r\n3. three\nfour")).toEqual(["one", "two", "three", "four"]);
  });
});
