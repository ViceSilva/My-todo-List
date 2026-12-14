import { addDays, dayOfWeek, weekStart, weeksBetween, type LocalDate } from "./dates.ts";
import type { Series } from "./schemas.ts";

/** The rule fields of a series. */
export type RecurrenceRule = Pick<Series, "rule_type" | "weekdays" | "monthly_ordinal" | "anchor_week">;

/** Whether `rule` produces `date`. */
export function matchesRule(rule: RecurrenceRule, date: LocalDate): boolean {
  const dow = dayOfWeek(date);
  switch (rule.rule_type) {
    case "daily":
      return true;
    case "workdays":
      return dow <= 5;
    case "weekdays":
      return rule.weekdays.includes(dow);
    case "biweekly":
      // Whole weeks since the anchor week; even counts (week 1, 3, 5… of the series) match.
      return (
        rule.anchor_week !== null &&
        rule.weekdays.includes(dow) &&
        weeksBetween(rule.anchor_week, date) % 2 === 0
      );
    case "monthly": {
      if (rule.monthly_ordinal === null || !rule.weekdays.includes(dow)) return false;
      if (rule.monthly_ordinal === -1) {
        // Last: the same weekday a week later falls in another month.
        return addDays(date, 7).slice(0, 7) !== date.slice(0, 7);
      }
      // Nth: days 1–7 hold the 1st such weekday, 8–14 the 2nd, and so on.
      const dayOfMonth = Number(date.slice(8, 10));
      return Math.ceil(dayOfMonth / 7) === rule.monthly_ordinal;
    }
  }
}

/** Every scheduled date the rule produces from `from` to `to`, inclusive, ascending. */
export function scheduledDates(rule: RecurrenceRule, from: LocalDate, to: LocalDate): LocalDate[] {
  const dates: LocalDate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (matchesRule(rule, d)) dates.push(d);
  return dates;
}

/** Monday of the week holding the first `day` (ISO weekday) on or after `start`: week 1 of a biweekly series. */
export function biweeklyAnchor(start: LocalDate, day: number): LocalDate {
  return weekStart(addDays(start, (day - dayOfWeek(start) + 7) % 7));
}
