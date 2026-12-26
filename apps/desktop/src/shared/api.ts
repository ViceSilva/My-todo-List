import type { Category, Series, SyncEngine, Todo } from "@todo/core";
import type { ExportFormat } from "../main/exportData.ts";
import type { Settings } from "./settings.ts";

export type { ExportFormat };

type Arg<M extends keyof SyncEngine, I extends number = 0> = SyncEngine[M] extends (...a: infer A) => unknown ? A[I] : never;

// The narrow API the main process exposes to the UI (preload puts it on `window.todo`).
// Reads come from the local SQLite copy; writes go through the sync engine.

export type SessionInfo = { signedIn: false } | { signedIn: true; serverUrl: string; email: string };
export type SignInInput = { email: string; password: string };
export type SignInResult = { ok: true } | { ok: false; error: string };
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

/** How sync is doing: changes still waiting to be sent, and whether the server last answered. */
export type SyncStatus = { pending: number; online: boolean };
export type ExportResult = { ok: true; path: string } | { ok: false; error: string | null };

/**
 * Pushed from main to the UI: query again on `changed`; show sign-in on `signed-out`; tell the
 * user on `sync-rejected` (the server refused a change, which has been undone locally).
 */
export type DesktopEvent =
  | { kind: "changed"; source: "local" | "pull" }
  | { kind: "signed-out" }
  | { kind: "status"; status: SyncStatus }
  | { kind: "sync-rejected"; message: string };

export interface DesktopApi {
  session(): Promise<SessionInfo>;
  signIn(input: SignInInput): Promise<SignInResult>;
  /** Creates an account on the server and signs in to it. */
  createAccount(input: CreateAccountInput): Promise<SignInResult>;
  signOut(): Promise<void>;

  /** Live todos dated `from`..`to` inclusive (`YYYY-MM-DD`), by date, sort_key, then id. */
  todosBetween(from: string, to: string, categoryId?: string): Promise<Todo[]>;
  /** Live undated todos by sort_key then id. */
  backlog(categoryId?: string): Promise<Todo[]>;
  categories(): Promise<Category[]>;
  series(): Promise<Series[]>;

  createTodo(fields: Arg<"createTodo">): Promise<string>;
  editTodo(id: string, fields: Arg<"editTodo", 1>): Promise<void>;
  moveTodo(id: string, to: { date?: string | null; sort_key: string }): Promise<void>;
  toggleDone(id: string): Promise<void>;
  deleteTodo(id: string): Promise<void>;
  createCategory(fields: Arg<"createCategory">): Promise<string>;
  editCategory(id: string, fields: Arg<"editCategory", 1>): Promise<void>;
  deleteCategory(id: string): Promise<void>;
  createSeries(fields: Arg<"createSeries">): Promise<string>;
  editSeries(id: string, fields: Arg<"editSeries", 1>): Promise<void>;
  deleteSeries(id: string): Promise<void>;
  /** MCP tokens of this account (talks to the server; they are not kept offline). */
  listTokens(): Promise<TokenResult<McpToken[]>>;
  /** Creates a token valid through `expiresOn` (`YYYY-MM-DD`); the returned secret is shown only now. */
  createToken(input: { name: string; expiresOn: string }): Promise<TokenResult<NewMcpToken>>;
  setTokenExpiry(id: string, expiresOn: string): Promise<TokenResult<McpToken>>;
  deleteToken(id: string): Promise<TokenResult<null>>;
  /** Push and pull now (rejects when offline). */
  sync(): Promise<void>;

  syncStatus(): Promise<SyncStatus>;
  /** Asks where to save, then writes the whole planner there. `error: null` = cancelled. */
  exportData(format: ExportFormat): Promise<ExportResult>;
  copyText(text: string): Promise<void>;
  /** Opens an http(s) link in the default browser. */
  openExternal(url: string): Promise<void>;
  notify(title: string, body: string): Promise<void>;
  /** Hides the quick-capture window. */
  closeCapture(): Promise<void>;

  /** UI state from the local settings file (works signed out too). */
  loadSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
}

/** Every method above; the only IPC channels main registers (`todo:<method>`). */
export const API_METHODS = [
  "session",
  "signIn",
  "createAccount",
  "signOut",
  "todosBetween",
  "backlog",
  "categories",
  "series",
  "createTodo",
  "editTodo",
  "moveTodo",
  "toggleDone",
  "deleteTodo",
  "createCategory",
  "editCategory",
  "deleteCategory",
  "createSeries",
  "editSeries",
  "deleteSeries",
  "listTokens",
  "createToken",
  "setTokenExpiry",
  "deleteToken",
  "sync",
  "syncStatus",
  "exportData",
  "copyText",
  "openExternal",
  "notify",
  "closeCapture",
  "loadSettings",
  "saveSettings",
] as const satisfies readonly (keyof DesktopApi)[];

// Compile-time check that API_METHODS lists every DesktopApi method.
const allListed: Exclude<keyof DesktopApi, (typeof API_METHODS)[number]> extends never ? true : false = true;
void allListed;

export const EVENT_CHANNEL = "todo:event";

/** What the UI sees on `window.todo`. */
export interface Bridge extends DesktopApi {
  onEvent(listener: (e: DesktopEvent) => void): () => void;
}
