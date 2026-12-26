import { createContext, useContext } from "react";

// The desktop's light/dark tokens (styles.css), same values.

export interface Palette {
  bg: string;
  surface: string;
  field: string;
  text: string;
  muted: string;
  done: string;
  faint: string;
  border: string;
  fieldBorder: string;
  line: string;
  accent: string;
  accentText: string;
  press: string;
  danger: string;
  dangerBg: string;
  scrim: string;
}

export const LIGHT: Palette = {
  bg: "#fbfbf9", surface: "#ffffff", field: "#ffffff", text: "#1f1f22", muted: "#6b6b72", done: "#8f8f95", faint: "#c9c9cc",
  border: "#e6e6e3", fieldBorder: "#d4d4d0", line: "#efefec", accent: "#d2363c", accentText: "#ffffff",
  press: "rgba(0,0,0,0.07)", danger: "#c0392b", dangerBg: "#fdf1ef", scrim: "rgba(20,20,22,0.32)",
};

export const DARK: Palette = {
  bg: "#18181a", surface: "#212124", field: "#1b1b1e", text: "#e8e8ea", muted: "#94949b", done: "#6c6c73", faint: "#4a4a50",
  border: "#2e2e33", fieldBorder: "#3d3d43", line: "#27272b", accent: "#ff6b6f", accentText: "#18181a",
  press: "rgba(255,255,255,0.08)", danger: "#ff7a6b", dangerBg: "#2a1d1c", scrim: "rgba(0,0,0,0.55)",
};

export const ThemeContext = createContext<{ c: Palette; dark: boolean }>({ c: LIGHT, dark: false });
export const useTheme = () => useContext(ThemeContext);

export const RADIUS = 6;
