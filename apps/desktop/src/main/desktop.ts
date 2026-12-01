import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { HttpError, LocalDateSchema, SyncEngine, httpTransport, type Op, type SocketLike } from "@todo/core";
import type { DesktopApi, DesktopEvent, SessionInfo, SignInResult } from "../shared/api.ts";
import { parseSettings, readSettings } from "../shared/settings.ts";
import type { SqliteStorage } from "./sqliteStorage.ts";

// Main-process logic behind the UI's API: sign-in and the stored session, the sync engine's
// lifetime, local queries and change events. Electron specifics (safeStorage, ipcMain,
// the window) are injected so this runs under plain Node in tests.

/** Electron `safeStorage` (Windows DPAPI) or a stand-in. */
export interface SecretBox {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string;
}

export interface DesktopDeps {
  storage: SqliteStorage;
  /** Where the encrypted session (server URL, email, token) is kept. */
  sessionFile: string;
  /** UI settings (view, date, filter, backlog, theme) as JSON. */
  settingsFile: string;
  secrets: SecretBox;
  /** Sends an event to the UI. */
  emit: (e: DesktopEvent) => void;
  /** Opens `GET /sync/ws` with the bearer token. */
  openSocket: (url: string, token: string) => SocketLike;
  fetch?: typeof fetch;
  /** Shown in the server's session list. */
  deviceName?: string;
}

interface Session {
  serverUrl: string;
  email: string;
  token: string;
}

export function createDesktop(deps: DesktopDeps) {
  const doFetch = deps.fetch ?? fetch;
  let session: Session | null = null;
  let engine: SyncEngine | null = null;
  let unsubscribe: (() => void) | null = null;

  const startEngine = (s: Session) => {
    session = s;
    engine = new SyncEngine({ storage: deps.storage, transport: httpTransport({ baseUrl: s.serverUrl, token: s.token, fetch: doFetch }) });
    const offChange = engine.onChange((e) => deps.emit({ kind: "changed", source: e.source }));
    const offRejected = engine.onRejected(({ op, reason }) => {
      console.warn("sync: server rejected op", op.op_id, op.entity, op.kind, op.id, reason);
      deps.emit({ kind: "sync-rejected", message: rejectedMessage(op, reason) });
    });
    unsubscribe = () => (offChange(), offRejected());
    const wsUrl = new URL("/sync/ws", s.serverUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    engine.start({ openSocket: () => deps.openSocket(wsUrl.href, s.token), onError: onSyncError });
  };

  const stopEngine = () => {
    engine?.stop();
    unsubscribe?.();
    engine = null;
    unsubscribe = null;
  };

  const forgetSession = () => {
    stopEngine();
    session = null;
    rmSync(deps.sessionFile, { force: true });
  };

  /** A 401 means the session was revoked or expired: sign out here too. Other server errors are logged. */
  function onSyncError(err: unknown) {
    if (!(err instanceof HttpError)) return; // usually just offline
    if (session && err.status === 401) {
      forgetSession();
      deps.emit({ kind: "signed-out" });
    } else {
      console.warn("sync failed:", err);
    }
  }

  const requireEngine = () => {
    if (!engine) throw new Error("Not signed in.");
    return engine;
  };

  // Resume a stored session.
  if (existsSync(deps.sessionFile) && deps.secrets.isAvailable()) {
    try {
      startEngine(JSON.parse(deps.secrets.decrypt(readFileSync(deps.sessionFile))) as Session);
    } catch {
      forgetSession();
    }
  }

  const api: DesktopApi = {
    async session(): Promise<SessionInfo> {
      return session ? { signedIn: true, serverUrl: session.serverUrl, email: session.email } : { signedIn: false };
    },

    async signIn({ serverUrl, email, password }): Promise<SignInResult> {
      let origin: string;
      try {
        const url = new URL(serverUrl.trim());
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
        origin = url.origin;
      } catch {
        return { ok: false, error: "Enter a valid server URL, e.g. https://todo.example.com" };
      }
      let res: Response;
      try {
        res = await doFetch(new URL("/auth/login", origin), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: email.trim(), password, ...(deps.deviceName ? { device_name: deps.deviceName } : {}) }),
        });
      } catch {
        return { ok: false, error: "Can't reach the server." };
      }
      if (res.status === 401 || res.status === 400) return { ok: false, error: "Email or password is incorrect." };
      if (res.status === 429) return { ok: false, error: "Too many attempts. Try again later." };
      if (!res.ok) return { ok: false, error: `The server answered ${res.status}.` };
      const { token } = (await res.json()) as { token: string };

      stopEngine();
      const s: Session = { serverUrl: origin, email: email.trim(), token };
      const account = `${origin} ${s.email.toLowerCase()}`;
      if ((await deps.storage.account()) !== account) await deps.storage.resetForAccount(account);
      // Without OS encryption the token lives in memory only: sign in again next launch.
      if (deps.secrets.isAvailable()) writeFileSync(deps.sessionFile, deps.secrets.encrypt(JSON.stringify(s)));
      startEngine(s);
      return { ok: true };
    },

    async signOut() {
      const s = session;
      forgetSession();
      if (!s) return;
      try {
        await doFetch(new URL("/auth/logout", s.serverUrl), { method: "POST", headers: { authorization: `Bearer ${s.token}` } });
      } catch {
        // Offline: the token is gone from this device; it can be revoked from another one.
      }
    },

    todosBetween: async (from, to, categoryId) =>
      deps.storage.todosBetween(LocalDateSchema.parse(from), LocalDateSchema.parse(to), optionalId(categoryId)),
    backlog: async (categoryId) => deps.storage.backlog(optionalId(categoryId)),
    categories: () => deps.storage.categories(),
    series: () => deps.storage.series(),

    createTodo: async (fields) => requireEngine().createTodo(fields),
    editTodo: async (id, fields) => requireEngine().editTodo(id, fields),
    moveTodo: async (id, to) => requireEngine().moveTodo(id, to),
    toggleDone: async (id) => requireEngine().toggleDone(id),
    deleteTodo: async (id) => requireEngine().deleteTodo(id),
    createCategory: async (fields) => requireEngine().createCategory(fields),
    editCategory: async (id, fields) => requireEngine().editCategory(id, fields),
    deleteCategory: async (id) => requireEngine().deleteCategory(id),
    createSeries: async (fields) => requireEngine().createSeries(fields),
    editSeries: async (id, fields) => requireEngine().editSeries(id, fields),
    deleteSeries: async (id) => requireEngine().deleteSeries(id),
    async sync() {
      try {
        await requireEngine().sync();
      } catch (err) {
        onSyncError(err);
        throw err;
      }
    },

    async loadSettings() {
      try {
        return readSettings(JSON.parse(readFileSync(deps.settingsFile, "utf8")));
      } catch {
        return readSettings({});
      }
    },
    async saveSettings(settings) {
      writeFileSync(deps.settingsFile, JSON.stringify(parseSettings(settings)));
    },
  };

  return {
    api,
    /** Call when the window regains focus. */
    focus: () => engine?.focus(),
    close: stopEngine,
  };
}

/** A user-facing line for a change the server refused. */
function rejectedMessage(op: Op, reason: string | undefined): string {
  const fields = "fields" in op ? (op.fields as { title?: string; name?: string }) : {};
  const label = fields.title ?? fields.name;
  const what = { todo: "todo", series: "repeating todo", category: "category" }[op.entity];
  const subject = label ? `${what} "${label}"` : `a ${what}`;
  return `The server couldn't save a change to ${subject}${reason ? ` (${reason})` : ""}, so it was undone.`;
}

function optionalId(id: unknown): string | undefined {
  if (id === undefined || id === null) return undefined;
  if (typeof id !== "string") throw new TypeError("categoryId must be a string");
  return id;
}
