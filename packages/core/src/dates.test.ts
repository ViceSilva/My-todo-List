import { describe, expect, it } from "vitest";
import { addDays, dayOfWeek, today, weekStart, weeksBetween, windowEnd } from "./dates.ts";

describe("weeks start on Monday", () => {
  it("weekStart of every day Mon..Sun is that Monday", () => {
    // 2026-11-30 is a Monday
    for (const d of ["2026-11-30", "2026-12-02", "2026-12-05", "2026-12-06"]) {
      expect(weekStart(d)).toBe("2026-11-30");
    }
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
  });

  it("weekStart crosses year ends", () => {
    // 2027-01-03 is a Sunday; its week starts Mon 2026-12-28
    expect(weekStart("2027-01-03")).toBe("2026-12-28");
  });

  it("dayOfWeek is 1 for Monday through 7 for Sunday", () => {
    expect(dayOfWeek("2026-11-30")).toBe(1);
    expect(dayOfWeek("2026-12-04")).toBe(5);
    expect(dayOfWeek("2026-12-06")).toBe(7);
  });

  it("weeksBetween counts whole weeks between the weeks of two dates", () => {
    expect(weeksBetween("2026-11-30", "2026-12-06")).toBe(0);
    expect(weeksBetween("2026-11-30", "2026-12-07")).toBe(1);
    expect(weeksBetween("2026-12-06", "2026-12-07")).toBe(1); // Sun -> next Mon
    expect(weeksBetween("2026-12-07", "2026-11-30")).toBe(-1);
    // spans both 2027 DST changes
    expect(weeksBetween("2027-03-29", "2027-10-04")).toBe(27);
  });
});

describe("windowEnd", () => {
  it("is the Sunday of the fourth week after the current week", () => {
    // current week Mon 11-30..Sun 12-06; four weeks later ends Sun 2027-01-03
    expect(windowEnd("2026-11-30")).toBe("2027-01-03");
    expect(windowEnd("2026-12-03")).toBe("2027-01-03");
    expect(windowEnd("2026-12-06")).toBe("2027-01-03");
  });

  it("moves once a week, on Monday", () => {
    expect(windowEnd("2026-12-07")).toBe("2027-01-10");
  });

  it("is unaffected by DST changes inside the window", () => {
    // week of the April 2026 fall-back: Mon 03-30..Sun 04-05
    expect(windowEnd("2026-04-04")).toBe("2026-05-03");
    // week of the September 2026 spring-forward: Mon 08-31..Sun 09-06
    expect(windowEnd("2026-09-06")).toBe("2026-10-04");
  });
});

describe("addDays", () => {
  it("crosses month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("moves exactly one calendar day across DST changes", () => {
    expect(addDays("2026-04-04", 1)).toBe("2026-04-05");
    expect(addDays("2026-09-05", 1)).toBe("2026-09-06");
    expect(addDays("2026-09-06", -1)).toBe("2026-09-05");
  });
});

describe("today", () => {
  it("is the Chile calendar date, not the UTC date", () => {
    // 02:00 UTC on Jan 15 is 23:00 on Jan 14 in Santiago (summer, UTC-3)
    expect(today(new Date("2026-01-15T02:00:00Z"))).toBe("2026-01-14");
  });

  it("uses UTC-4 in winter, not a fixed UTC-3 offset", () => {
    // 03:30 UTC on Jul 1 is 23:30 on Jun 30 in Santiago (winter, UTC-4)
    expect(today(new Date("2026-07-01T03:30:00Z"))).toBe("2026-06-30");
  });

  it("handles the April fall-back night (Apr 4 24:00 becomes 23:00)", () => {
    expect(today(new Date("2026-04-05T02:59:00Z"))).toBe("2026-04-04"); // 23:59 UTC-3
    expect(today(new Date("2026-04-05T03:30:00Z"))).toBe("2026-04-04"); // 23:30 again, UTC-4
    expect(today(new Date("2026-04-05T04:00:00Z"))).toBe("2026-04-05"); // 00:00 UTC-4
  });

  it("handles the September spring-forward night (midnight does not exist)", () => {
    expect(today(new Date("2026-09-06T03:59:00Z"))).toBe("2026-09-05"); // 23:59 UTC-4
    expect(today(new Date("2026-09-06T04:00:00Z"))).toBe("2026-09-06"); // 01:00 UTC-3
  });
});
