// UI-only state kept in a local settings file (docs/architecture.md > Clients > State).

export type View = "week" | "workweek" | "day";
export type Theme = "system" | "light" | "dark";
export type Accent = "red" | "blue" | "green" | "violet" | "amber" | "graphite";
export type Density = "comfortable" | "compact";

export const ACCENTS: readonly Accent[] = ["red", "blue", "green", "violet", "amber", "graphite"];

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
  accent: Accent;
  density: Density;
  /** Faint ruled lines under each column, like a paper planner. */
  ruledLines: boolean;
  /** A desktop notification when a timed todo starts. */
  reminders: boolean;
  /** Ctrl+Alt+Space opens a small capture window from anywhere. */
  quickCapture: boolean;
  /** Closing the window leaves the app in the tray. */
  closeToTray: boolean;
  startWithWindows: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  view: "week",
  date: null,
  categoryId: null,
  backlogOpen: true,
  hideDone: false,
  theme: "system",
  accent: "red",
  density: "comfortable",
  ruledLines: true,
  reminders: false,
  quickCapture: true,
  closeToTray: false,
  startWithWindows: true,
};

const VIEWS: readonly unknown[] = ["week", "workweek", "day"];
const THEMES: readonly unknown[] = ["system", "light", "dark"];
const DENSITIES: readonly unknown[] = ["comfortable", "compact"];
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Each field of `raw` that is valid, defaults for the rest. */
export function readSettings(raw: unknown): Settings {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const oneOf = <K extends keyof Settings>(key: K, allowed: readonly unknown[]) => (allowed.includes(r[key]) ? (r[key] as Settings[K]) : d[key]);
  const flag = <K extends keyof Settings>(key: K) => (typeof r[key] === "boolean" ? (r[key] as Settings[K]) : d[key]);
  return {
    view: oneOf("view", VIEWS),
    date: isDate(r["date"]) ? r["date"] : d.date,
    categoryId: typeof r["categoryId"] === "string" ? r["categoryId"] : d.categoryId,
    backlogOpen: flag("backlogOpen"),
    hideDone: flag("hideDone"),
    theme: oneOf("theme", THEMES),
    accent: oneOf("accent", ACCENTS),
    density: oneOf("density", DENSITIES),
    ruledLines: flag("ruledLines"),
    reminders: flag("reminders"),
    quickCapture: flag("quickCapture"),
    closeToTray: flag("closeToTray"),
    startWithWindows: flag("startWithWindows"),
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
