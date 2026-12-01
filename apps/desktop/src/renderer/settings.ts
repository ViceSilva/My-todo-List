import { createContext, useContext } from "react";
import type { Settings } from "../shared/settings.ts";

// UI state (view, date, filter, backlog, theme): loaded once by <App>, saved on every change.

export type SettingsStore = { settings: Settings; update: (patch: Partial<Settings>) => void };

export const SettingsContext = createContext<SettingsStore | null>(null);

export function useSettings(): SettingsStore {
  const store = useContext(SettingsContext);
  if (!store) throw new Error("useSettings outside <App>");
  return store;
}
