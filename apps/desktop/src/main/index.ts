import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";
import electronUpdater from "electron-updater";
import WebSocket from "ws";
import type { SocketLike } from "@todo/core";
import { API_METHODS, EVENT_CHANNEL, type DesktopEvent } from "../shared/api.ts";
import type { Settings } from "../shared/settings.ts";
import { createDesktop } from "./desktop.ts";
import { isAllowedNavigation, webPreferences } from "./hardening.ts";
import { SqliteStorage } from "./sqliteStorage.ts";
import { startAutoUpdate } from "./updates.ts";
import { loadWindowState, saveWindowState } from "./windowState.ts";
import { trayIcon } from "./trayIcon.ts";

// Electron entry: wires the testable pieces (desktop.ts, sqliteStorage.ts) to the real window.

const here = fileURLToPath(new URL(".", import.meta.url));
const devServer = process.env["ELECTRON_RENDERER_URL"];

/** The better-sqlite3 build for Electron's ABI (scripts/electron-native.ts); node_modules holds the Node one. */
const nativeBinding = app.isPackaged
  ? join(process.resourcesPath, "native", "better_sqlite3.node")
  : join(app.getAppPath(), "native", "electron", "better_sqlite3.node");

if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(() => {
  // Nothing but writing to the clipboard (the "Copy" buttons) is allowed.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "clipboard-sanitized-write"));

  const data = app.getPath("userData");
  const storage = new SqliteStorage(join(data, "todo.db"), { nativeBinding });
  let win: BrowserWindow | null = null;
  let capture: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let quitting = false;
  let settings: Settings | null = null;
  const appUrl = devServer ?? new URL("../renderer/index.html", import.meta.url).href;
  const preload = join(here, "../preload/index.cjs");

  const emit = (e: DesktopEvent) => {
    for (const w of [win, capture]) if (w && !w.isDestroyed()) w.webContents.send(EVENT_CHANNEL, e);
  };

  const showMain = () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const lockDown = (w: BrowserWindow) => {
    w.webContents.on("will-navigate", (e, url) => {
      if (!isAllowedNavigation(appUrl, url)) e.preventDefault();
    });
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  };

  /** A small always-on-top box for adding a todo from any program. */
  const openCapture = () => {
    if (capture && !capture.isDestroyed()) {
      capture.show();
      capture.focus();
      return;
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = 560;
    capture = new BrowserWindow({
      width,
      height: 150,
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height / 4),
      frame: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      title: "Quick add",
      webPreferences: webPreferences(preload),
    });
    lockDown(capture);
    capture.on("blur", () => capture?.close());
    capture.on("closed", () => (capture = null));
    capture.once("ready-to-show", () => {
      capture?.show();
      capture?.focus();
    });
    void capture.loadURL(`${appUrl}#capture`);
  };

  const CAPTURE_KEYS = "CommandOrControl+Alt+Space";

  /** Applies the settings that are the main process's job. */
  const apply = (next: Settings) => {
    const before = settings;
    settings = next;

    if (before?.quickCapture !== next.quickCapture) {
      globalShortcut.unregister(CAPTURE_KEYS);
      if (next.quickCapture && !globalShortcut.register(CAPTURE_KEYS, openCapture)) console.warn(`${CAPTURE_KEYS} is taken by another program`);
    }

    if (next.closeToTray && !tray) {
      tray = new Tray(nativeImage.createFromBuffer(trayIcon()));
      tray.setToolTip("Todo");
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "Open Todo", click: showMain },
          { label: "Quick add", click: openCapture },
          { type: "separator" },
          { label: "Quit", click: () => app.quit() },
        ]),
      );
      tray.on("click", showMain);
    } else if (!next.closeToTray && tray) {
      tray.destroy();
      tray = null;
    }

    // Installed builds only, so `pnpm dev` doesn't register Electron itself.
    if (app.isPackaged && before?.startWithWindows !== next.startWithWindows) app.setLoginItemSettings({ openAtLogin: next.startWithWindows });
  };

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
    emit,
    onSettings: apply,
    shell: {
      chooseSaveFile: async (name) => {
        const r = await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath("documents"), name) });
        return r.canceled ? null : (r.filePath ?? null);
      },
      copyText: (text) => clipboard.writeText(text),
      openExternal: (url) => shell.openExternal(url),
      notify: (title, body) => {
        if (!Notification.isSupported()) return;
        const n = new Notification({ title, body });
        n.on("click", showMain);
        n.show();
      },
      closeCapture: () => capture?.close(),
    },
  });

  for (const method of API_METHODS) {
    ipcMain.handle(`todo:${method}`, (event, ...args: unknown[]) => {
      if (![win, capture].some((w) => w && !w.isDestroyed() && event.sender === w.webContents)) throw new Error("Unknown sender");
      return (desktop.api[method] as (...a: unknown[]) => unknown)(...args);
    });
  }

  const stateFile = join(data, "window.json");
  const { maximized, ...bounds } = loadWindowState(
    stateFile,
    screen.getAllDisplays().map((d) => d.workArea),
  );
  win = new BrowserWindow({
    ...bounds,
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: "Todo",
    autoHideMenuBar: true,
    webPreferences: webPreferences(preload),
  });
  lockDown(win);
  win.on("focus", () => desktop.focus());
  win.once("ready-to-show", () => {
    if (maximized) win?.maximize();
    win?.show();
  });
  win.on("close", (e) => {
    saveWindowState(stateFile, { ...win!.getNormalBounds(), maximized: win!.isMaximized() });
    if (settings?.closeToTray && !quitting) {
      e.preventDefault();
      win!.hide();
    } else {
      capture?.destroy();
    }
  });
  win.on("closed", () => {
    win = null;
    app.quit();
  });
  void win.loadURL(appUrl);
  apply(desktop.settings());

  const reminders = setInterval(() => void desktop.tick().catch((e) => console.error("reminders failed", e)), 30_000);

  // electron-updater is CommonJS: take autoUpdater off the default export.
  startAutoUpdate({
    isPackaged: app.isPackaged,
    updater: electronUpdater.autoUpdater,
    onError: (e) => console.error("update check failed", e),
  });

  app.on("second-instance", showMain);
  app.on("before-quit", () => (quitting = true));
  // After the windows are gone, so nothing queries a closed database.
  app.on("will-quit", () => {
    clearInterval(reminders);
    globalShortcut.unregisterAll();
    tray?.destroy();
    desktop.close();
    storage.close();
  });
});

app.on("window-all-closed", () => app.quit());

