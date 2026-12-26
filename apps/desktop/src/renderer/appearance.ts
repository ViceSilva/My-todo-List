import { useEffect } from "react";
import type { Settings } from "../shared/settings.ts";

/** Puts the look settings on <html>, where styles.css reads them. */
export function useAppearance(settings: Settings | null) {
  const theme = settings?.theme;
  const accent = settings?.accent;
  const density = settings?.density;
  const lines = settings?.ruledLines;
  useEffect(() => {
    const root = document.documentElement;
    const set = (name: string, value: string | undefined) => (value ? root.setAttribute(name, value) : root.removeAttribute(name));
    // "system" follows the OS (prefers-color-scheme); light/dark force it.
    set("data-theme", theme === "light" || theme === "dark" ? theme : undefined);
    set("data-accent", accent === "red" ? undefined : accent);
    set("data-density", density === "compact" ? density : undefined);
    set("data-lines", lines ? "ruled" : undefined);
  }, [theme, accent, density, lines]);
}
