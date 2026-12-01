import { describe, expect, it } from "vitest";
import { matchesRule, scheduledDates, type RecurrenceRule } from "./recurrence.ts";

const rule = (r: Partial<RecurrenceRule> & Pick<RecurrenceRule, "rule_type">): RecurrenceRule => ({
  weekdays: [],
  monthly_ordinal: null,
  anchor_week: null,
  ...r,
});

// Calendar reference: 2026-11-30 is a Monday.
describe("daily", () => {
  it("produces every date in the range, inclusive", () => {
    expect(scheduledDates(rule({ rule_type: "daily" }), "2026-11-28", "2026-12-02")).toEqual([
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
  });

  it("returns nothing for an empty range", () => {
    expect(scheduledDates(rule({ rule_type: "daily" }), "2026-12-02", "2026-12-01")).toEqual([]);
  });

  it("covers a single-day range", () => {
    expect(scheduledDates(rule({ rule_type: "daily" }), "2026-12-01", "2026-12-01")).toEqual(["2026-12-01"]);
  });
});

describe("workdays", () => {
  it("produces Monday to Friday and skips the weekend", () => {
    expect(scheduledDates(rule({ rule_type: "workdays" }), "2026-12-03", "2026-12-08")).toEqual([
      "2026-12-03", // Thu
      "2026-12-04", // Fri
      "2026-12-07", // Mon
      "2026-12-08", // Tue
    ]);
  });
});

describe("chosen weekdays", () => {
  it("produces only the chosen days (Mon, Wed, Fri)", () => {
    expect(
      scheduledDates(rule({ rule_type: "weekdays", weekdays: [1, 3, 5] }), "2026-11-30", "2026-12-13"),
    ).toEqual(["2026-11-30", "2026-12-02", "2026-12-04", "2026-12-07", "2026-12-09", "2026-12-11"]);
  });

  it("supports Sunday (7) and ignores the order the days were chosen in", () => {
    expect(scheduledDates(rule({ rule_type: "weekdays", weekdays: [7, 6] }), "2026-11-30", "2026-12-07")).toEqual([
      "2026-12-05",
      "2026-12-06",
    ]);
  });

  it("produces nothing when no day is chosen", () => {
    expect(scheduledDates(rule({ rule_type: "weekdays", weekdays: [] }), "2026-11-30", "2026-12-13")).toEqual([]);
  });
});

describe("biweekly", () => {
  // Every other Thursday; the anchor week (Mon 2026-11-30) is week 1.
  const everyOtherThursday = rule({ rule_type: "biweekly", weekdays: [4], anchor_week: "2026-11-30" });

  it("matches the anchor week and every second week after it", () => {
    expect(scheduledDates(everyOtherThursday, "2026-11-30", "2027-01-10")).toEqual([
      "2026-12-03",
      "2026-12-17",
      "2026-12-31",
    ]);
  });

  it("stays in step across a year end and a range starting in an off week", () => {
    expect(scheduledDates(everyOtherThursday, "2026-12-21", "2027-01-24")).toEqual([
      "2026-12-31",
      "2027-01-14",
    ]);
  });

  it("matches even-numbered week counts before the anchor too", () => {
    expect(scheduledDates(everyOtherThursday, "2026-11-09", "2026-11-29")).toEqual(["2026-11-19"]);
  });

  it("produces nothing without an anchor week (guards a malformed rule)", () => {
    expect(
      scheduledDates(rule({ rule_type: "biweekly", weekdays: [4] }), "2026-11-30", "2026-12-31"),
    ).toEqual([]);
  });
});

describe("monthly", () => {
  const monthly = (ordinal: RecurrenceRule["monthly_ordinal"], weekday: number) =>
    rule({ rule_type: "monthly", monthly_ordinal: ordinal, weekdays: [weekday] });

  it("2nd Thursday is the second Thursday on or after the 1st", () => {
    expect(scheduledDates(monthly(2, 4), "2026-12-01", "2027-02-28")).toEqual([
      "2026-12-10",
      "2027-01-14",
      "2027-02-11",
    ]);
  });

  it("1st weekday can fall on the 1st itself", () => {
    // Dec 2026 starts on a Tuesday, Jan 2027 on a Friday.
    expect(scheduledDates(monthly(1, 2), "2026-12-01", "2027-01-31")).toEqual(["2026-12-01", "2027-01-05"]);
    expect(scheduledDates(monthly(1, 5), "2026-12-01", "2027-01-31")).toEqual(["2026-12-04", "2027-01-01"]);
  });

  it("4th weekday is the latest ordinal and always exists", () => {
    expect(scheduledDates(monthly(4, 1), "2026-12-01", "2027-02-28")).toEqual([
      "2026-12-28",
      "2027-01-25",
      "2027-02-22",
    ]);
  });

  it("last Friday counts back from the month's end", () => {
    expect(scheduledDates(monthly(-1, 5), "2026-12-01", "2027-02-28")).toEqual([
      "2026-12-25",
      "2027-01-29",
      "2027-02-26",
    ]);
  });

  it("last weekday can be the final day of the month, including a leap day", () => {
    expect(scheduledDates(monthly(-1, 7), "2027-02-01", "2027-02-28")).toEqual(["2027-02-28"]);
    expect(scheduledDates(monthly(-1, 2), "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
  });

  it("only returns matches inside a range that cuts months short", () => {
    expect(scheduledDates(monthly(2, 4), "2026-12-11", "2027-01-14")).toEqual(["2027-01-14"]);
  });
});

describe("matchesRule", () => {
  it("agrees with scheduledDates on single dates", () => {
    const lastFriday = rule({ rule_type: "monthly", monthly_ordinal: -1, weekdays: [5] });
    expect(matchesRule(lastFriday, "2026-12-25")).toBe(true);
    expect(matchesRule(lastFriday, "2026-12-18")).toBe(false);
    expect(matchesRule(rule({ rule_type: "workdays" }), "2026-12-05")).toBe(false);
  });
});
