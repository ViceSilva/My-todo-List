import { readFileSync, writeFileSync } from "node:fs";

// Remembers the window's size, place and maximized state between launches.

export interface Bounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}
export type WindowState = Bounds & { maximized: boolean };

const FALLBACK: WindowState = { width: 1280, height: 800, maximized: false };
const int = (v: unknown): v is number => Number.isInteger(v);

/** The saved state, or the default. A position off every screen is forgotten. */
export function loadWindowState(file: string, screens: Required<Bounds>[]): WindowState {
  let raw: Partial<WindowState>;
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as Partial<WindowState>;
  } catch {
    return FALLBACK;
  }
  const { x, y, width, height, maximized } = raw ?? {};
  if (!int(width) || !int(height) || width < 400 || height < 300) return FALLBACK;
  const visible = int(x) && int(y) && screens.some((s) => x < s.x + s.width - 100 && x + width > s.x + 100 && y >= s.y - 20 && y < s.y + s.height - 100);
  return { width, height, maximized: maximized === true, ...(visible ? { x: x as number, y: y as number } : {}) };
}

export function saveWindowState(file: string, state: WindowState): void {
  try {
    writeFileSync(file, JSON.stringify(state));
  } catch (err) {
    console.warn("couldn't save the window state", err);
  }
}
