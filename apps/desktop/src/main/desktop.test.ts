import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Op, PullResponse, SocketLike, Todo } from "@todo/core";
import type { DesktopEvent } from "../shared/api.ts";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";
import { createDesktop, type SecretBox } from "./desktop.ts";
import { SqliteStorage } from "./sqliteStorage.ts";

// The main-process side of the desktop app, driven through the same API the UI calls over IPC.
// The server is a fake `fetch`; the WebSocket is a fake socket.

const SERVER = "https://api.example.test";
const TOKEN = "t0ken-abc";

const tokenRow = { id: "tok-1", name: "Claude", created_at: "2026-12-01T10:00:00Z", last_used_at: "2026-12-01T10:00:00Z", expires_on: "2027-01-01", expired: false };

function fakeServer(opts: { password?: string } = {}) {
  const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const pushed: Op[] = [];
  let pull: PullResponse = { seq: 0, categories: [], series: [], todos: [] };
  let revoked = false;
  let down = false;
  let rejecting = false;
  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    if (down) throw new TypeError("fetch failed");
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const method = init.method ?? "GET";
    calls.push({ method, url: url.href, auth: headers.get("authorization"), body });
    if (url.pathname === "/auth/login") {
      return body.password === (opts.password ?? "secret") ? json(200, { token: TOKEN }) : json(401, { error: "invalid_credentials" });
    }
    if (revoked || headers.get("authorization") !== `Bearer ${TOKEN}`) return json(401, { error: "unauthorized" });
    if (url.pathname === "/auth/logout") return json(204);
    if (url.pathname === "/sync/push") {
      const ops = (body as { ops: Op[] }).ops;
      pushed.push(...ops);
      const status = rejecting ? "rejected" : "applied";
      return json(200, { seq: 1, results: ops.map((o) => ({ op_id: o.op_id, status, ...(rejecting ? { reason: "invalid" } : {}) })) });
    }
    if (url.pathname === "/sync/pull") {
      const r = pull;
      pull = { ...r, categories: [], series: [], todos: [] };
      return json(200, r);
    }
    if (url.pathname === "/auth/tokens" && method === "GET") return json(200, [tokenRow]);
    if (url.pathname === "/auth/tokens" && method === "POST") {
      return body.expires_on === "1999-01-01"
        ? json(400, { error: "invalid_expiry", message: "The expiry date must be from today to 365 days ahead." })
        : json(201, { ...tokenRow, name: body.name, expires_on: body.expires_on, token: "new-secret" });
    }
    if (url.pathname.startsWith("/auth/tokens/")) {
      if (url.pathname.endsWith("/gone")) return json(404);
      return method === "DELETE" ? json(204) : json(200, { ...tokenRow, expires_on: body.expires_on });
    }
    return json(404);
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    calls,
    pushed,
    serve: (r: Partial<PullResponse> & { seq: number }) => (pull = { categories: [], series: [], todos: [], ...r }),
    revoke: () => (revoked = true),
    setDown: (v: boolean) => (down = v),
    /** Every pushed op comes back `rejected`. */
    setRejecting: (v: boolean) => (rejecting = v),
  };
}

const EXTRA = (({ accent, density, ruledLines, reminders, quickCapture, closeToTray, startWithWindows }) =>
  ({ accent, density, ruledLines, reminders, quickCapture, closeToTray, startWithWindows }))(DEFAULT_SETTINGS);

/** Reversible stand-in for Electron's safeStorage. */
const secrets: SecretBox = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from([...Buffer.from(s, "utf8")].map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString("utf8"),
};

function fakeSockets() {
  const opened: { url: string; token: string; socket: SocketLike & { closed: boolean } }[] = [];
  const open = (url: string, token: string) => {
    const socket = { onopen: null, onmessage: null, onclose: null, onerror: null, closed: false, close() { this.closed = true; } };
    opened.push({ url, token, socket });
    return socket;
  };
  return { open, opened };
}

const dirs: string[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(server = fakeServer(), dir = mkdtempSync(join(tmpdir(), "todo-desktop-")), serverUrl = SERVER) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const storage = new SqliteStorage(join(dir, "todo.db"));
  const sockets = fakeSockets();
  const events: DesktopEvent[] = [];
  const desktop = createDesktop({
    serverUrl,
    storage,
    sessionFile: join(dir, "session.bin"),
    settingsFile: join(dir, "settings.json"),
    secrets,
    fetch: server.fetch,
    openSocket: sockets.open,
    deviceName: "Test PC",
    emit: (e) => events.push(e),
  });
  cleanups.push(() => {
    desktop.close();
    storage.close();
  });
  return { desktop, api: desktop.api, server, sockets, events, dir, storage };
}

const signIn = (api: ReturnType<typeof setup>["api"], password = "secret") =>
  api.signIn({ email: "me@example.com", password });

function serverTodo(fields: Partial<Todo> = {}): Todo {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    version: 1,
    field_versions: {},
    seq: 5,
    deleted_at: null,
    title: "From the server",
    description: null,
    start_time: null,
    duration_min: null,
    category_id: null,
    overdue_behavior: "move_forward",
    date: "2026-12-01",
    sort_key: "a0",
    done: false,
    series_id: null,
    series_date: null,
    overridden_fields: [],
    deleted_by: null,
    ...fields,
  };
}

describe("sign-in", () => {
  it("starts signed out, and actions refuse to run", async () => {
    const { api } = setup();
    expect(await api.session()).toEqual({ signedIn: false });
    await expect(api.createTodo({ title: "x", date: null, sort_key: "a0" })).rejects.toThrow(/signed in/i);
  });

  it("signs in with server URL, email and password and keeps the token encrypted on disk", async () => {
    const { api, server, dir } = setup();
    expect(await signIn(api)).toEqual({ ok: true });

    expect(server.calls[0]).toMatchObject({
      method: "POST",
      url: `${SERVER}/auth/login`,
      body: { email: "me@example.com", password: "secret", device_name: "Test PC" },
    });
    expect(await api.session()).toEqual({ signedIn: true, serverUrl: SERVER, email: "me@example.com" });
    const onDisk = readFileSync(join(dir, "session.bin"));
    expect(onDisk.toString("utf8")).not.toContain(TOKEN);
    expect(secrets.decrypt(onDisk)).toContain(TOKEN);
  });

  it("signs in to the configured server, keeping only the origin of its URL", async () => {
    const { api, server } = setup(fakeServer(), undefined, `${SERVER}/some/path/`);
    await signIn(api);
    expect(server.calls[0]!.url).toBe(`${SERVER}/auth/login`);
    expect(await api.session()).toMatchObject({ serverUrl: SERVER });
  });

  it("reports wrong credentials and an unreachable server without signing in", async () => {
    const { api, server } = setup();
    expect(await signIn(api, "nope")).toEqual({ ok: false, error: "Email or password is incorrect." });
    server.setDown(true);
    expect(await signIn(api)).toEqual({ ok: false, error: "Can't reach the server." });
    expect(await api.session()).toEqual({ signedIn: false });
  });

  it("opens the sync WebSocket with the bearer token and syncs right away", async () => {
    const { api, server, sockets } = setup();
    server.serve({ seq: 5, todos: [serverTodo()] });
    await signIn(api);

    expect(sockets.opened).toMatchObject([{ url: "wss://api.example.test/sync/ws", token: TOKEN }]);
    await vi.waitFor(async () => expect(await api.todosBetween("2026-12-01", "2026-12-01")).toEqual([serverTodo()]));
    expect(server.calls.filter((c) => c.url.includes("/sync/")).every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("stays signed in across a restart", async () => {
    const first = setup();
    await signIn(first.api);
    for (const c of cleanups.splice(0)) c();

    const second = setup(first.server, first.dir);
    expect(await second.api.session()).toEqual({ signedIn: true, serverUrl: SERVER, email: "me@example.com" });
    expect(second.sockets.opened).toHaveLength(1);
  });

  it("signs out: revokes the session on the server, forgets the token and closes the socket", async () => {
    const { api, server, sockets, dir } = setup();
    await signIn(api);
    await api.signOut();

    expect(server.calls.some((c) => c.url === `${SERVER}/auth/logout` && c.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(await api.session()).toEqual({ signedIn: false });
    expect(existsSync(join(dir, "session.bin"))).toBe(false);
    expect(sockets.opened[0]!.socket.closed).toBe(true);
  });

  it("signs out locally when the server says the session was revoked", async () => {
    const { api, server, events } = setup();
    await signIn(api);
    server.revoke();
    await expect(api.sync()).rejects.toThrow();

    expect(await api.session()).toEqual({ signedIn: false });
    expect(events).toContainEqual({ kind: "signed-out" });
  });

  describe("MCP tokens", () => {
    it("lists, creates, re-dates and deletes tokens with the session's bearer token", async () => {
      const { api, server } = setup();
      await signIn(api);

      expect(await api.listTokens()).toEqual({ ok: true, value: [tokenRow] });
      const made = await api.createToken({ name: "Laptop", expiresOn: "2027-02-01" });
      expect(made).toMatchObject({ ok: true, value: { name: "Laptop", expires_on: "2027-02-01", token: "new-secret" } });
      expect(await api.setTokenExpiry("tok-1", "2027-03-01")).toMatchObject({ ok: true, value: { expires_on: "2027-03-01" } });
      expect(await api.deleteToken("tok-1")).toEqual({ ok: true, value: null });

      const calls = server.calls.filter((c) => c.url.includes("/auth/tokens"));
      expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
        "GET /auth/tokens",
        "POST /auth/tokens",
        "PATCH /auth/tokens/tok-1",
        "DELETE /auth/tokens/tok-1",
      ]);
      expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
      expect(calls[1]!.body).toEqual({ name: "Laptop", expires_on: "2027-02-01" });
    });

    it("turns server and network failures into readable errors", async () => {
      const { api, server } = setup();
      await signIn(api);

      expect(await api.createToken({ name: "x", expiresOn: "1999-01-01" })).toEqual({
        ok: false,
        error: "The expiry date must be from today to 365 days ahead.",
      });
      expect(await api.deleteToken("gone")).toEqual({ ok: false, error: "That token no longer exists." });
      server.setDown(true);
      expect(await api.listTokens()).toEqual({ ok: false, error: "Can't reach the server." });
    });

    it("refuses when signed out, and signs out when the server revokes the session", async () => {
      const { api, server, events } = setup();
      expect(await api.listTokens()).toEqual({ ok: false, error: "Not signed in." });
      await signIn(api);
      server.revoke();
      expect(await api.listTokens()).toMatchObject({ ok: false });
      expect(await api.session()).toEqual({ signedIn: false });
      expect(events).toContainEqual({ kind: "signed-out" });
    });
  });

  it("keeps local data when signing back in to the same server, wipes it for another server", async () => {
    const { api, server, dir } = setup();
    await signIn(api);
    const id = await api.createTodo({ title: "Mine", date: "2026-12-01", sort_key: "a0" });
    await api.signOut();

    await signIn(api);
    expect((await api.todosBetween("2026-12-01", "2026-12-01")).map((t) => t.id)).toEqual([id]);
    await api.signOut();
    for (const c of cleanups.splice(0)) c(); // close this instance before reopening the same data folder

    const other = setup(server, dir, "https://other.example.test");
    await signIn(other.api);
    expect(await other.api.todosBetween("2026-12-01", "2026-12-01")).toEqual([]);
  });
});

describe("actions and change events", () => {
  it("writes locally, tells the UI to re-query, and pushes the change", async () => {
    const { api, server, events } = setup();
    await signIn(api);
    const id = await api.createTodo({ title: "Buy milk", date: "2026-12-01", sort_key: "a0" });

    expect(events).toContainEqual({ kind: "changed", source: "local" });
    expect(await api.todosBetween("2026-12-01", "2026-12-07")).toMatchObject([{ id, title: "Buy milk", done: false }]);
    await vi.waitFor(() => expect(server.pushed.map((o) => o.id)).toContain(id));

    await api.toggleDone(id);
    expect(await api.todosBetween("2026-12-01", "2026-12-01")).toMatchObject([{ id, done: true }]);
  });

  it("emits a pull change when another device's change arrives", async () => {
    const { api, server, events } = setup();
    await signIn(api);
    await vi.waitFor(() => expect(server.calls.some((c) => c.url.includes("/sync/pull"))).toBe(true));
    server.serve({ seq: 6, todos: [serverTodo({ date: null })] });
    await api.sync();

    expect(events).toContainEqual({ kind: "changed", source: "pull" });
    expect(await api.backlog()).toEqual([serverTodo({ date: null })]);
  });

  it("tells the UI and logs when the server rejects a change, which is undone locally", async () => {
    const { api, server, events } = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    await signIn(api);
    server.setRejecting(true);
    await api.createTodo({ title: "Too much", date: "2026-12-01", sort_key: "a0" });
    await api.sync();

    expect(events).toContainEqual({ kind: "sync-rejected", message: expect.stringContaining("Too much") });
    expect(warn).toHaveBeenCalled();
    expect(await api.todosBetween("2026-12-01", "2026-12-01")).toEqual([]);
  });

  it("validates query arguments from the UI", async () => {
    const { api } = setup();
    await signIn(api);
    await expect(api.todosBetween("monday", "2026-12-07")).rejects.toThrow();
  });
});

describe("UI settings", () => {
  it("starts with defaults and keeps saved settings across restarts, signed in or not", async () => {
    const dir = mkdtempSync(join(tmpdir(), "todo-desktop-"));
    const first = setup(fakeServer(), dir);
    expect(await first.api.loadSettings()).toEqual({ view: "week", date: null, views: [], viewId: null, backlogOpen: true, hideDone: false, theme: "system", ...EXTRA });

    const saved = { date: "2026-12-03", views: [{ id: "v1", name: "Home", categoryIds: ["c1"], uncategorized: false }], viewId: "v1", backlogOpen: false, hideDone: true, ...EXTRA, accent: "blue" as const, view: "day" as const, theme: "dark" as const };
    await first.api.saveSettings(saved);
    first.desktop.close();

    const second = setup(fakeServer(), dir);
    expect(await second.api.loadSettings()).toEqual(saved);
  });

  it("falls back to defaults for a corrupt file or bad values, and refuses to save bad values", async () => {
    const { api, dir } = setup();
    writeFileSync(join(dir, "settings.json"), "{not json");
    expect((await api.loadSettings()).view).toBe("week");

    writeFileSync(join(dir, "settings.json"), JSON.stringify({ view: "month", date: "soon", views: "none", viewId: 7, backlogOpen: "no", theme: "light" }));
    expect(await api.loadSettings()).toEqual({ view: "week", date: null, views: [], viewId: null, backlogOpen: true, hideDone: false, theme: "light", ...EXTRA });
    await expect(api.saveSettings({ view: "month" } as never)).rejects.toThrow();
  });
});
