// UI-only state kept in a local settings file (docs/architecture.md > Clients > State).

export type View = "week" | "workweek" | "day";
export type Theme = "system" | "light" | "dark";

export interface Settings {
  view: View;
  /** Any date in the shown chunk; null = today. */
  date: string | null;
  /** Category filter; null = all todos. */
  categoryId: string | null;
  backlogOpen: boolean;
  /** Hide completed todos from the planner. */
  hideDone: boolean;
  theme: Theme;
}

export const DEFAULT_SETTINGS: Settings = { view: "week", date: null, categoryId: null, backlogOpen: true, hideDone: false, theme: "system" };

const VIEWS: readonly unknown[] = ["week", "workweek", "day"];
const THEMES: readonly unknown[] = ["system", "light", "dark"];
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Each field of `raw` that is valid, defaults for the rest. */
export function readSettings(raw: unknown): Settings {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  return {
    view: VIEWS.includes(r["view"]) ? (r["view"] as View) : d.view,
    date: isDate(r["date"]) ? r["date"] : d.date,
    categoryId: typeof r["categoryId"] === "string" ? r["categoryId"] : d.categoryId,
    backlogOpen: typeof r["backlogOpen"] === "boolean" ? r["backlogOpen"] : d.backlogOpen,
    hideDone: typeof r["hideDone"] === "boolean" ? r["hideDone"] : d.hideDone,
    theme: THEMES.includes(r["theme"]) ? (r["theme"] as Theme) : d.theme,
  };
}

/** Throws unless every field of `raw` is valid. */
export function parseSettings(raw: unknown): Settings {
  const s = readSettings(raw);
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (r?.[k] !== s[k]) throw new TypeError(`invalid setting: ${k}`);
  }
  return s;
}
