import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { HttpError, LocalDateSchema, SyncEngine, httpTransport, today, type Op, type SocketLike, type Transport } from "@todo/core";
import type { DesktopApi, DesktopEvent, McpToken, NewMcpToken, SessionInfo, SignInResult, TokenResult } from "../shared/api.ts";
import { parseSettings, readSettings, type Settings } from "../shared/settings.ts";
import { exportText } from "./exportData.ts";
import { createReminders } from "./reminders.ts";
import type { SqliteStorage } from "./sqliteStorage.ts";

// Main-process logic behind the UI's API: sign-in and the stored session, the sync engine's
// lifetime, local queries and change events. Electron specifics (safeStorage, ipcMain,
// the window) are injected so this runs under plain Node in tests.

/** The bits of the operating system the API reaches for (Electron's in the app). */
export interface Shell {
  /** Where to save a file, or null if the user cancels. */
  chooseSaveFile(suggestedName: string): Promise<string | null>;
  copyText(text: string): void;
  openExternal(url: string): Promise<void>;
  notify(title: string, body: string): void;
  closeCapture(): void;
}

/** Electron `safeStorage` (Windows DPAPI) or a stand-in. */
export interface SecretBox {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string;
}

export interface DesktopDeps {
  /** The one server this build signs in to (set at build time, not typed by the user). */
  serverUrl: string;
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
  shell?: Shell;
  /** Called when the UI saves its settings (main applies the ones that are its job). */
  onSettings?: (settings: Settings) => void;
  /** Shown in the server's session list. */
  deviceName?: string;
}

interface Session {
  serverUrl: string;
  email: string;
  token: string;
}

export function createDesktop(deps: DesktopDeps) {
  const url = new URL(deps.serverUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`Bad server URL: ${deps.serverUrl}`);
  const origin = url.origin;
  const doFetch = deps.fetch ?? fetch;
  let session: Session | null = null;
  let engine: SyncEngine | null = null;
  let unsubscribe: (() => void) | null = null;

  let online = true;
  const syncStatus = async () => ({
    pending: engine ? (await deps.storage.transaction((tx) => tx.outbox())).length : 0,
    online,
  });
  let lastStatus = "";
  /** Tells the UI when the status changed. */
  const reportStatus = () => {
    void syncStatus().then(
      (status) => {
        const key = JSON.stringify(status);
        if (key === lastStatus) return;
        lastStatus = key;
        deps.emit({ kind: "status", status });
      },
      () => {}, // the database is closing
    );
  };
  const setOnline = (next: boolean) => {
    online = next;
    reportStatus();
  };

  const startEngine = (s: Session) => {
    session = s;
    engine = new SyncEngine({ storage: deps.storage, transport: watched(httpTransport({ baseUrl: s.serverUrl, token: s.token, fetch: doFetch })) });
    const offChange = engine.onChange((e) => {
      deps.emit({ kind: "changed", source: e.source });
      reportStatus();
    });
    const offRejected = engine.onRejected(({ op, reason }) => {
      console.warn("sync: server rejected op", op.op_id, op.entity, op.kind, op.id, reason);
      deps.emit({ kind: "sync-rejected", message: rejectedMessage(op, reason) });
    });
    unsubscribe = () => (offChange(), offRejected());
    const wsUrl = new URL("/sync/ws", s.serverUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    engine.start({ openSocket: () => deps.openSocket(wsUrl.href, s.token), onError: onSyncError });
  };

  /** Notes whether each request reached the server. */
  function watched(t: Transport): Transport {
    const note = async <T>(request: Promise<T>): Promise<T> => {
      try {
        const result = await request;
        // After the engine has removed what was sent from the outbox.
        setTimeout(() => setOnline(true), 0);
        return result;
      } catch (err) {
        setOnline(err instanceof HttpError);
        throw err;
      }
    };
    return { push: (ops, deviceId) => note(t.push(ops, deviceId)), pull: (since) => note(t.pull(since)) };
  }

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

  type AuthReply = { ok: true; token: string } | { ok: false; status: number; error: string };
  /** POSTs to an /auth route; the status comes back so each caller words its own errors. */
  async function authRequest(path: string, body: Record<string, string>): Promise<AuthReply> {
    let res: Response;
    try {
      res = await doFetch(new URL(path, origin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, ...(deps.deviceName ? { device_name: deps.deviceName } : {}) }),
      });
    } catch {
      return { ok: false, status: 0, error: "Can't reach the server." };
    }
    if (res.status === 429) return { ok: false, status: 429, error: "Too many attempts. Try again later." };
    if (!res.ok) return { ok: false, status: res.status, error: `The server answered ${res.status}.` };
    const { token } = (await res.json()) as { token: string };
    return { ok: true, token };
  }

  async function startSession(email: string, token: string) {
    stopEngine();
    const s: Session = { serverUrl: origin, email, token };
    const account = `${origin} ${s.email.toLowerCase()}`;
    if ((await deps.storage.account()) !== account) await deps.storage.resetForAccount(account);
    // Without OS encryption the token lives in memory only: sign in again next launch.
    if (deps.secrets.isAvailable()) writeFileSync(deps.sessionFile, deps.secrets.encrypt(JSON.stringify(s)));
    startEngine(s);
  }

  /** Calls a signed-in server route with this device's token. A 401 signs out, as sync does. */
  async function tokenRequest<T>(method: string, path: string, body?: object): Promise<TokenResult<T>> {
    const s = session;
    if (!s) return { ok: false, error: "Not signed in." };
    let res: Response;
    try {
      res = await doFetch(new URL(path, s.serverUrl), {
        method,
        headers: { authorization: `Bearer ${s.token}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      return { ok: false, error: "Can't reach the server." };
    }
    if (res.status === 401) {
      forgetSession();
      deps.emit({ kind: "signed-out" });
      return { ok: false, error: "Your session ended. Sign in again." };
    }
    if (res.status === 404) return { ok: false, error: "That token no longer exists." };
    if (!res.ok) {
      const message = ((await res.json().catch(() => null)) as { message?: string } | null)?.message;
      return { ok: false, error: message ?? `The server answered ${res.status}.` };
    }
    return { ok: true, value: (res.status === 204 ? null : await res.json()) as T };
  }

  const requireShell = () => {
    if (!deps.shell) throw new Error("Not available here.");
    return deps.shell;
  };

  const tickReminders = createReminders({
    todayTodos: (date) => deps.storage.todosBetween(date, date),
    notify: (title, body) => deps.shell?.notify(title, body),
  });

  const loadSettings = (): Settings => {
    try {
      return readSettings(JSON.parse(readFileSync(deps.settingsFile, "utf8")));
    } catch {
      return readSettings({});
    }
  };

  const api: DesktopApi = {
    async session(): Promise<SessionInfo> {
      return session ? { signedIn: true, serverUrl: session.serverUrl, email: session.email } : { signedIn: false };
    },

    async signIn({ email, password }): Promise<SignInResult> {
      const r = await authRequest("/auth/login", { email: email.trim(), password });
      if (!r.ok) {
        if (r.status === 401 || r.status === 400) return { ok: false, error: "Email or password is incorrect." };
        return { ok: false, error: r.error };
      }
      await startSession(email.trim(), r.token);
      return { ok: true };
    },

    async createAccount({ email, password, signupCode }): Promise<SignInResult> {
      const r = await authRequest("/auth/register", { email: email.trim(), password, signup_code: signupCode });
      if (!r.ok) {
        if (r.status === 403) return { ok: false, error: "That sign-up code is not valid." };
        if (r.status === 404) return { ok: false, error: "This server isn't accepting new accounts." };
        if (r.status === 409) return { ok: false, error: "That email is already registered." };
        if (r.status === 400) return { ok: false, error: "Check the email, and use a password of at least 12 characters." };
        return { ok: false, error: r.error };
      }
      await startSession(email.trim(), r.token);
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
    listTokens: () => tokenRequest<McpToken[]>("GET", "/auth/tokens"),
    createToken: ({ name, expiresOn }) => tokenRequest<NewMcpToken>("POST", "/auth/tokens", { name, expires_on: expiresOn }),
    setTokenExpiry: (id, expiresOn) => tokenRequest<McpToken>("PATCH", `/auth/tokens/${encodeURIComponent(id)}`, { expires_on: expiresOn }),
    deleteToken: (id) => tokenRequest<null>("DELETE", `/auth/tokens/${encodeURIComponent(id)}`),
    async sync() {
      try {
        await requireEngine().sync();
      } catch (err) {
        onSyncError(err);
        throw err;
      }
    },

    syncStatus,

    async exportData(format) {
      if (format !== "json" && format !== "markdown") throw new TypeError("unknown format");
      const extension = format === "json" ? "json" : "md";
      const path = await requireShell().chooseSaveFile(`todo-${today(new Date())}.${extension}`);
      if (!path) return { ok: false, error: null };
      const [dated, undated, categories, series] = await Promise.all([
        deps.storage.todosBetween("0001-01-01", "9999-12-31"),
        deps.storage.backlog(),
        deps.storage.categories(),
        deps.storage.series(),
      ]);
      try {
        writeFileSync(path, exportText(format, { todos: [...dated, ...undated], categories, series }, new Date()));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      return { ok: true, path };
    },

    async copyText(text) {
      if (typeof text !== "string") throw new TypeError("text must be a string");
      requireShell().copyText(text);
    },

    async openExternal(link) {
      const target = new URL(link);
      if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("Only web links can be opened.");
      await requireShell().openExternal(target.href);
    },

    async notify(title, body) {
      requireShell().notify(String(title), String(body));
    },

    async closeCapture() {
      requireShell().closeCapture();
    },

    loadSettings: async () => loadSettings(),
    async saveSettings(settings) {
      const valid = parseSettings(settings);
      writeFileSync(deps.settingsFile, JSON.stringify(valid));
      deps.onSettings?.(valid);
    },
  };

  return {
    api,
    settings: loadSettings,
    /** Call every half minute or so; sends reminders when they are switched on. */
    async tick() {
      if (session && loadSettings().reminders) await tickReminders();
    },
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
