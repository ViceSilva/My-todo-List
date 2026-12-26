import { addDays, dayOfWeek, type Category, type LocalDate } from "@todo/core";

// Quick add: "Gym @7:30 ~1h #health >fri" sets time, duration, category and day while
// typing. Every shortcut has its own mark, so ordinary text ("run 5km at 7") is left alone.

export interface QuickAdd {
  title: string;
  start_time?: string;
  duration_min?: number;
  category_id?: string;
  /** Set only when the text names a day; null = backlog. */
  date?: LocalDate | null;
}

// English and Spanish day names, Monday first. Any prefix of 3+ letters works.
const WEEKDAYS = [
  ["monday", "lunes"],
  ["tuesday", "martes"],
  ["wednesday", "miercoles"],
  ["thursday", "jueves"],
  ["friday", "viernes"],
  ["saturday", "sabado"],
  ["sunday", "domingo"],
];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function parseTime(text: string): string | null {
  const m = /^(\d{1,2})(?:[:h.](\d{2})?)?(am|pm)?$/i.exec(text);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const half = m[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseDuration(text: string): number | null {
  const m = /^(?:(\d+(?:\.\d+)?)h(?:(\d+)m?)?|(\d+)m(?:in)?)$/i.exec(text);
  if (!m) return null;
  const minutes = m[3] ? Number(m[3]) : Math.round(Number(m[1]) * 60) + Number(m[2] ?? 0);
  return minutes > 0 && minutes <= 24 * 60 ? minutes : null;
}

function parseDay(text: string, now: LocalDate): LocalDate | null | undefined {
  const t = plain(text);
  if (t === "backlog" || t === "someday") return null;
  if (t === "today" || t === "hoy") return now;
  if (t === "tomorrow" || t === "manana") return addDays(now, 1);
  if (t === "next" || t === "nextweek") return addDays(now, 8 - dayOfWeek(now));
  const plus = /^\+(\d{1,3})([dw]?)$/.exec(t);
  if (plus) return addDays(now, Number(plus[1]) * (plus[2] === "w" ? 7 : 1));
  if (t.length >= 3) {
    const i = WEEKDAYS.findIndex((names) => names.some((n) => n.startsWith(t)));
    // The next such day; naming today's weekday means a week from now.
    if (i !== -1) return addDays(now, ((i + 1 - dayOfWeek(now) + 6) % 7) + 1);
  }
  const dm = /^(\d{1,2})[/-](\d{1,2})$/.exec(t);
  if (dm) {
    // Day/month, as in Chile; a date already past means next year.
    for (const year of [Number(now.slice(0, 4)), Number(now.slice(0, 4)) + 1]) {
      const date = `${year}-${dm[2]!.padStart(2, "0")}-${dm[1]!.padStart(2, "0")}`;
      const ms = Date.parse(`${date}T00:00:00Z`);
      if (!Number.isNaN(ms) && new Date(ms).toISOString().startsWith(date) && date >= now) return date;
    }
  }
  return undefined;
}

function findCategory(name: string, categories: Category[]): Category | undefined {
  const t = plain(name);
  if (!t) return undefined;
  const squash = (c: Category) => plain(c.name).replace(/\s+/g, "");
  return categories.find((c) => squash(c) === t) ?? categories.find((c) => squash(c).startsWith(t));
}

/** Splits `text` into a title and the fields its marks name. Anything unrecognized stays in the title. */
export function parseQuickAdd(text: string, categories: Category[], now: LocalDate): QuickAdd {
  const out: Omit<QuickAdd, "title"> = {};
  const words = text.trim().split(/\s+/);
  const kept = words.filter((word) => {
    const mark = word[0];
    const rest = word.slice(1);
    if (mark === "@" && out.start_time === undefined) {
      const time = parseTime(rest);
      if (time) return (out.start_time = time), false;
    }
    if (mark === "~" && out.duration_min === undefined) {
      const minutes = parseDuration(rest);
      if (minutes) return (out.duration_min = minutes), false;
    }
    if (mark === "#" && out.category_id === undefined) {
      const category = findCategory(rest, categories);
      if (category) return (out.category_id = category.id), false;
    }
    if (mark === ">" && out.date === undefined) {
      const date = parseDay(rest, now);
      if (date !== undefined) return (out.date = date), false;
    }
    return true;
  });
  // A todo needs a title: text that is only marks is taken literally.
  if (kept.length === 0) return { title: text.trim() };
  return { title: kept.join(" "), ...out };
}

/** A pasted list as separate todo texts: one per non-empty line, without bullets or checkboxes. */
export function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)?(?:\[[ xX]?\]\s*)?/, "").trim())
    .filter(Boolean);
}
