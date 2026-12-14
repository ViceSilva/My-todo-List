import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, app, ipcMain, safeStorage, session } from "electron";
import electronUpdater from "electron-updater";
import WebSocket from "ws";
import type { SocketLike } from "@todo/core";
import { API_METHODS, EVENT_CHANNEL } from "../shared/api.ts";
import { createDesktop } from "./desktop.ts";
import { isAllowedNavigation, webPreferences } from "./hardening.ts";
import { SqliteStorage } from "./sqliteStorage.ts";
import { startAutoUpdate } from "./updates.ts";

// Electron entry: wires the testable pieces (desktop.ts, sqliteStorage.ts) to the real window.

const here = fileURLToPath(new URL(".", import.meta.url));
const devServer = process.env["ELECTRON_RENDERER_URL"];

/** The better-sqlite3 build for Electron's ABI (scripts/electron-native.ts); node_modules holds the Node one. */
const nativeBinding = app.isPackaged
  ? join(process.resourcesPath, "native", "better_sqlite3.node")
  : join(app.getAppPath(), "native", "electron", "better_sqlite3.node");

if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  const data = app.getPath("userData");
  const storage = new SqliteStorage(join(data, "todo.db"), { nativeBinding });
  let win: BrowserWindow | null = null;

  const desktop = createDesktop({
    serverUrl: __SERVER_URL__,
    storage,
    sessionFile: join(data, "session.bin"),
    settingsFile: join(data, "settings.json"),
    secrets: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
    openSocket: (url, token) => new WebSocket(url, { headers: { authorization: `Bearer ${token}` } }) as unknown as SocketLike,
    deviceName: `Desktop (${hostname()})`,
    emit: (e) => win?.webContents.send(EVENT_CHANNEL, e),
  });

  for (const method of API_METHODS) {
    ipcMain.handle(`todo:${method}`, (event, ...args: unknown[]) => {
      if (!win || event.sender !== win.webContents) throw new Error("Unknown sender");
      return (desktop.api[method] as (...a: unknown[]) => unknown)(...args);
    });
  }

  win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title: "Todo",
    autoHideMenuBar: true,
    webPreferences: webPreferences(join(here, "../preload/index.cjs")),
  });
  const appUrl = devServer ?? new URL("../renderer/index.html", import.meta.url).href;
  win.webContents.on("will-navigate", (e, url) => {
    if (!isAllowedNavigation(appUrl, url)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.on("focus", () => desktop.focus());
  win.once("ready-to-show", () => win?.show());
  void win.loadURL(appUrl);

  // Start with Windows (installed builds only, so `pnpm dev` doesn't register Electron itself).
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true });

  // electron-updater is CommonJS: take autoUpdater off the default export.
  startAutoUpdate({
    isPackaged: app.isPackaged,
    updater: electronUpdater.autoUpdater,
    onError: (e) => console.error("update check failed", e),
  });

  app.on("second-instance", () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on("before-quit", () => {
    desktop.close();
    storage.close();
  });
});

app.on("window-all-closed", () => app.quit());

