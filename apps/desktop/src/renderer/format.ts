import type { LocalDate } from "@todo/core";

const format = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
  return (date: LocalDate) => f.format(new Date(`${date}T00:00:00Z`));
};

/** "Tue, Dec 1" */
export const labelOf = format({ weekday: "short", month: "short", day: "numeric" });
/** "December 2026" */
export const monthLabel = format({ month: "long", year: "numeric" });
/** "Tue, Dec 1, 2026" */
export const longLabel = format({ weekday: "short", month: "short", day: "numeric", year: "numeric" });

/** "45m", "1h", "1h 30m" */
export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h}h` : "", m || !h ? `${m}m` : ""].filter(Boolean).join(" ");
}
