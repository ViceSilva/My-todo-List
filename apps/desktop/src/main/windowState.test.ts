import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadWindowState, saveWindowState } from "./windowState.ts";

const dir = mkdtempSync(join(tmpdir(), "todo-window-"));
const file = join(dir, "window.json");
const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }];
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("window state", () => {
  it("falls back without a file or with nonsense in it", () => {
    expect(loadWindowState(file, screens)).toEqual({ width: 1280, height: 800, maximized: false });
    writeFileSync(file, "null");
    expect(loadWindowState(file, screens).width).toBe(1280);
  });

  it("restores what was saved, dropping a position that is off screen", () => {
    saveWindowState(file, { x: 40, y: 50, width: 900, height: 600, maximized: true });
    expect(loadWindowState(file, screens)).toEqual({ x: 40, y: 50, width: 900, height: 600, maximized: true });
    saveWindowState(file, { x: 4000, y: 50, width: 900, height: 600, maximized: false });
    expect(loadWindowState(file, screens)).toEqual({ width: 900, height: 600, maximized: false });
  });
});
