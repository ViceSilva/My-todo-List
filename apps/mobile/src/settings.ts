import { createContext, useContext } from "react";

// UI state kept on the phone: shown day, category filter, backlog, hide-done and theme.

export type Theme = "system" | "light" | "dark";

export interface Settings {
  /** The shown day, `YYYY-MM-DD`; null = today. */
  date: string | null;
  /** Category filter; null = all todos. */
  categoryId: string | null;
  backlogOpen: boolean;
  /** Hide completed todos from the planner. */
  hideDone: boolean;
  theme: Theme;
}

export const DEFAULT_SETTINGS: Settings = { date: null, categoryId: null, backlogOpen: true, hideDone: false, theme: "system" };

const THEMES: readonly unknown[] = ["system", "light", "dark"];
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Each field of `raw` that is valid, defaults for the rest. */
export function readSettings(raw: unknown): Settings {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  return {
    date: isDate(r["date"]) ? r["date"] : d.date,
    categoryId: typeof r["categoryId"] === "string" ? r["categoryId"] : d.categoryId,
    backlogOpen: typeof r["backlogOpen"] === "boolean" ? r["backlogOpen"] : d.backlogOpen,
    hideDone: typeof r["hideDone"] === "boolean" ? r["hideDone"] : d.hideDone,
    theme: THEMES.includes(r["theme"]) ? (r["theme"] as Theme) : d.theme,
  };
}

export type SettingsStore = { settings: Settings; update: (patch: Partial<Settings>) => void };
export const SettingsContext = createContext<SettingsStore | null>(null);

export function useSettings(): SettingsStore {
  const store = useContext(SettingsContext);
  if (!store) throw new Error("useSettings outside <App>");
  return store;
}
