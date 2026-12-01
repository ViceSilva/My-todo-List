import { formatInTimeZone } from "date-fns-tz";

export const TIME_ZONE = "America/Santiago";

/** A calendar date as `YYYY-MM-DD`, with no time or zone attached. */
export type LocalDate = string;

/** The Chile calendar date at instant `now`. */
export function today(now: Date): LocalDate {
  return formatInTimeZone(now, TIME_ZONE, "yyyy-MM-dd");
}

// Calendar math runs on UTC midnights, where no day is ever 23 or 25 hours.
const DAY_MS = 86_400_000;
const toUtcMs = (date: LocalDate): number => Date.parse(`${date}T00:00:00Z`);
const fromUtcMs = (ms: number): LocalDate => new Date(ms).toISOString().slice(0, 10);

export function addDays(date: LocalDate, days: number): LocalDate {
  return fromUtcMs(toUtcMs(date) + days * DAY_MS);
}

/** ISO day of week: 1 = Monday … 7 = Sunday. */
export function dayOfWeek(date: LocalDate): number {
  return new Date(toUtcMs(date)).getUTCDay() || 7;
}

/** The Monday of the week containing `date`. */
export function weekStart(date: LocalDate): LocalDate {
  return addDays(date, 1 - dayOfWeek(date));
}

/** Whole weeks from the week of `from` to the week of `to` (negative if `to` is earlier). */
export function weeksBetween(from: LocalDate, to: LocalDate): number {
  return Math.round((toUtcMs(weekStart(to)) - toUtcMs(weekStart(from))) / (7 * DAY_MS));
}

/** Last date of the series window: the Sunday of the fourth week after the week of `today`. */
export function windowEnd(today: LocalDate): LocalDate {
  return addDays(weekStart(today), 4 * 7 + 6);
}
