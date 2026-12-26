import { HttpError, LocalDateSchema, SyncEngine, httpTransport, type Category, type Op, type Series, type SocketLike, type Todo } from "@todo/core";
import type { MobileStorage } from "./storage.ts";

// Sign-in, the stored session, the sync engine's lifetime, local queries and change events:
// the phone's counterpart of the desktop's main-process `createDesktop`.

export type SessionInfo = { signedIn: false } | { signedIn: true; serverUrl: string; email: string };
export type AuthResult = { ok: true } | { ok: false; error: string };
export type CreateAccountInput = { email: string; password: string; signupCode: string };

/** An MCP token as the server lists it; the secret is only returned once, when it is created. */
export interface McpToken {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string;
  /** Last valid day, `YYYY-MM-DD` (Chile time). */
  expires_on: string;
  expired: boolean;
}
export type NewMcpToken = McpToken & { token: string };
export type TokenResult<T> = { ok: true; value: T } | { ok: false; error: string };

export type AppEvent =
  | { kind: "changed"; source: "local" | "pull" }
  | { kind: "signed-out" }
  | { kind: "sync-rejected"; message: string };

/** Where the session (server URL, email, token) is kept: Android Keystore-backed storage in the app. */
export interface SecretStore {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  clear(): Promise<void>;
}

export interface SessionDeps {
  /** The one server this build signs in to. */
  serverUrl: string;
  storage: MobileStorage;
  secrets: SecretStore;
  /** Opens `GET /sync/ws` with the bearer token. */
  openSocket: (url: string, token: string) => SocketLike;
  fetch?: typeof fetch;
  deviceName?: string;
}

interface Stored {
  serverUrl: string;
  email: string;
  token: string;
}

export type TodoSession = Awaited<ReturnType<typeof createSession>>;

export async function createSession(deps: SessionDeps) {
  const url = new URL(deps.serverUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`Bad server URL: ${deps.serverUrl}`);
  const origin = url.origin;
  // React Native's fetch wants strings, not URL objects.
  const baseFetch = deps.fetch ?? fetch;
  const doFetch: typeof fetch = (input, init) => baseFetch(typeof input === "string" ? input : String(input), init);
  const listeners = new Set<(e: AppEvent) => void>();
  const emit = (e: AppEvent) => listeners.forEach((l) => l(e));
  let session: Stored | null = null;
  let engine: SyncEngine | null = null;
  let unsubscribe: (() => void) | null = null;

  const startEngine = (s: Stored) => {
    session = s;
    engine = new SyncEngine({ storage: deps.storage, transport: httpTransport({ baseUrl: s.serverUrl, token: s.token, fetch: doFetch }) });
    const offChange = engine.onChange((e) => emit({ kind: "changed", source: e.source }));
    const offRejected = engine.onRejected(({ op, reason }) => {
      console.warn("sync: server rejected op", op.op_id, op.entity, op.kind, op.id, reason);
      emit({ kind: "sync-rejected", message: rejectedMessage(op, reason) });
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

  const forgetSession = async () => {
    stopEngine();
    session = null;
    await deps.secrets.clear();
  };

  /** A 401 means the session was revoked or expired: sign out here too. Other server errors are logged. */
  function onSyncError(err: unknown) {
    if (!(err instanceof HttpError)) return; // usually just offline
    if (session && err.status === 401) void forgetSession().then(() => emit({ kind: "signed-out" }));
    else console.warn("sync failed:", err);
  }

  const requireEngine = () => {
    if (!engine) throw new Error("Not signed in.");
    return engine;
  };

  // Resume a stored session.
  const stored = await deps.secrets.get();
  if (stored) {
    try {
      startEngine(JSON.parse(stored) as Stored);
    } catch {
      await forgetSession();
    }
  }

  type AuthReply = { ok: true; token: string } | { ok: false; status: number; error: string };
  async function authRequest(path: string, body: Record<string, string>): Promise<AuthReply> {
    let res: Response;
    try {
      res = await doFetch(origin + path, {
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
    const s: Stored = { serverUrl: origin, email, token };
    const account = `${origin} ${s.email.toLowerCase()}`;
    if ((await deps.storage.account()) !== account) await deps.storage.resetForAccount(account);
    await deps.secrets.set(JSON.stringify(s));
    startEngine(s);
  }

  /** Calls a signed-in server route with this device's token. A 401 signs out, as sync does. */
  async function tokenRequest<T>(method: string, path: string, body?: object): Promise<TokenResult<T>> {
    const s = session;
    if (!s) return { ok: false, error: "Not signed in." };
    let res: Response;
    try {
      res = await doFetch(s.serverUrl + path, {
        method,
        headers: { authorization: `Bearer ${s.token}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      return { ok: false, error: "Can't reach the server." };
    }
    if (res.status === 401) {
      await forgetSession();
      emit({ kind: "signed-out" });
      return { ok: false, error: "Your session ended. Sign in again." };
    }
    if (res.status === 404) return { ok: false, error: "That token no longer exists." };
    if (!res.ok) {
      const message = ((await res.json().catch(() => null)) as { message?: string } | null)?.message;
      return { ok: false, error: message ?? `The server answered ${res.status}.` };
    }
    return { ok: true, value: (res.status === 204 ? null : await res.json()) as T };
  }

  type Arg<M extends keyof SyncEngine, I extends number = 0> = SyncEngine[M] extends (...a: infer A) => unknown ? A[I] : never;
  const optionalId = (id: string | undefined) => id || undefined;

  return {
    onEvent(listener: (e: AppEvent) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    info(): SessionInfo {
      return session ? { signedIn: true, serverUrl: session.serverUrl, email: session.email } : { signedIn: false };
    },

    async signIn(email: string, password: string): Promise<AuthResult> {
      const r = await authRequest("/auth/login", { email: email.trim(), password });
      if (!r.ok) {
        if (r.status === 401 || r.status === 400) return { ok: false, error: "Email or password is incorrect." };
        return { ok: false, error: r.error };
      }
      await startSession(email.trim(), r.token);
      return { ok: true };
    },

    async createAccount({ email, password, signupCode }: CreateAccountInput): Promise<AuthResult> {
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

    async signOut(): Promise<void> {
      const s = session;
      await forgetSession();
      if (!s) return;
      try {
        await doFetch(s.serverUrl + "/auth/logout", { method: "POST", headers: { authorization: `Bearer ${s.token}` } });
      } catch {
        // Offline: the token is gone from this device; it can be revoked from another one.
      }
    },

    todosBetween: (from: string, to: string, categoryId?: string): Promise<Todo[]> =>
      deps.storage.todosBetween(LocalDateSchema.parse(from), LocalDateSchema.parse(to), optionalId(categoryId)),
    backlog: (categoryId?: string): Promise<Todo[]> => deps.storage.backlog(optionalId(categoryId)),
    categories: (): Promise<Category[]> => deps.storage.categories(),
    series: (): Promise<Series[]> => deps.storage.series(),

    createTodo: (fields: Arg<"createTodo">) => requireEngine().createTodo(fields),
    editTodo: (id: string, fields: Arg<"editTodo", 1>) => requireEngine().editTodo(id, fields),
    moveTodo: (id: string, to: { date?: string | null; sort_key: string }) => requireEngine().moveTodo(id, to),
    toggleDone: (id: string) => requireEngine().toggleDone(id),
    deleteTodo: (id: string) => requireEngine().deleteTodo(id),
    createCategory: (fields: Arg<"createCategory">) => requireEngine().createCategory(fields),
    editCategory: (id: string, fields: Arg<"editCategory", 1>) => requireEngine().editCategory(id, fields),
    deleteCategory: (id: string) => requireEngine().deleteCategory(id),
    createSeries: (fields: Arg<"createSeries">) => requireEngine().createSeries(fields),
    editSeries: (id: string, fields: Arg<"editSeries", 1>) => requireEngine().editSeries(id, fields),
    deleteSeries: (id: string) => requireEngine().deleteSeries(id),

    listTokens: () => tokenRequest<McpToken[]>("GET", "/auth/tokens"),
    createToken: (name: string, expiresOn: string) => tokenRequest<NewMcpToken>("POST", "/auth/tokens", { name, expires_on: expiresOn }),
    setTokenExpiry: (id: string, expiresOn: string) => tokenRequest<McpToken>("PATCH", `/auth/tokens/${encodeURIComponent(id)}`, { expires_on: expiresOn }),
    deleteToken: (id: string) => tokenRequest<null>("DELETE", `/auth/tokens/${encodeURIComponent(id)}`),

    /** Push and pull now (rejects when offline). */
    async sync(): Promise<void> {
      try {
        await requireEngine().sync();
      } catch (err) {
        onSyncError(err);
        throw err;
      }
    },
    /** Call when the app returns to the foreground. */
    focus: () => engine?.focus(),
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
