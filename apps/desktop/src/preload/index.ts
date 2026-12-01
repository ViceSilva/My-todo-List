import { contextBridge, ipcRenderer } from "electron";
import { API_METHODS, EVENT_CHANNEL, type Bridge, type DesktopEvent } from "../shared/api.ts";

// Runs sandboxed with context isolation: exposes only the fixed API as `window.todo`.
const bridge = Object.fromEntries(
  API_METHODS.map((m) => [m, (...args: unknown[]) => ipcRenderer.invoke(`todo:${m}`, ...args)]),
) as unknown as Omit<Bridge, "onEvent">;

contextBridge.exposeInMainWorld("todo", {
  ...bridge,
  onEvent(listener: (e: DesktopEvent) => void) {
    const handler = (_: unknown, e: DesktopEvent) => listener(e);
    ipcRenderer.on(EVENT_CHANNEL, handler);
    return () => void ipcRenderer.off(EVENT_CHANNEL, handler);
  },
} satisfies Bridge);
