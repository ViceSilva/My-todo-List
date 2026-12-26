import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { MIN_PASSWORD_LENGTH } from "@todo/core";
import type { Bridge, SessionInfo, SyncStatus } from "../shared/api.ts";
import { ApiContext, useApi } from "./hooks.ts";
import type { Settings, Theme } from "../shared/settings.ts";
import { Planner } from "./Planner.tsx";
import { TokenManager } from "./TokenManager.tsx";
import { SettingsContext, useSettings } from "./settings.ts";
import { useAppearance } from "./appearance.ts";
import { Preferences } from "./Preferences.tsx";

// Session gate: sign-in screen or the signed-in shell with the planner.

export { useApi, useLiveQuery } from "./hooks.ts";

export function App({ api }: { api: Bridge }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  /** The latest change the server refused (shown until dismissed). */
  const [notice, setNotice] = useState<string | null>(null);
  const latest = useRef<Settings | null>(null);

  useEffect(() => {
    void api.loadSettings().then((s) => {
      latest.current = s;
      setSettings(s);
    });
  }, [api]);

  const update = useCallback(
    (patch: Partial<Settings>) => {
      if (!latest.current) return;
      const next = { ...latest.current, ...patch };
      latest.current = next;
      setSettings(next);
      void api.saveSettings(next);
    },
    [api],
  );
  const store = useMemo(() => settings && { settings, update }, [settings, update]);

  useAppearance(settings);

  useEffect(() => {
    const refresh = () => void api.session().then(setSession);
    refresh();
    return api.onEvent((e) => {
      if (e.kind === "signed-out") refresh();
      if (e.kind === "sync-rejected") setNotice(e.message);
    });
  }, [api]);

  return (
    <ApiContext.Provider value={api}>
      <SettingsContext.Provider value={store}>
        {notice && (
          <div role="alert" className="sync-notice">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        )}
        {session === null || store === null ? null : session.signedIn ? (
          <Shell email={session.email} serverUrl={session.serverUrl} onSignOut={() => void api.signOut().then(() => api.session().then(setSession))} />
        ) : (
          <SignIn onSignedIn={() => void api.session().then(setSession)} />
        )}
      </SettingsContext.Provider>
    </ApiContext.Provider>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const api = useApi();
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (creating) {
      if (password.length < MIN_PASSWORD_LENGTH) return setError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      if (password !== confirm) return setError("The passwords don't match.");
    }
    setBusy(true);
    const result = creating ? await api.createAccount({ email, password, signupCode: code }) : await api.signIn({ email, password });
    setBusy(false);
    if (result.ok) return onSignedIn();
    setError(result.error);
    setPassword("");
    setConfirm("");
  }

  function toggle() {
    setCreating(!creating);
    setError(null);
    setPassword("");
    setConfirm("");
  }

  return (
    <main className="signin">
      <form onSubmit={submit} className="signin-form">
        <h1>{creating ? "Create account" : "Sign in"}</h1>
        <label>
          Email
          <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input
            type="password"
            required
            autoComplete={creating ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {creating && (
          <>
            <label>
              Confirm password
              <input type="password" required autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </label>
            <label>
              Sign-up code
              <input type="text" required autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {creating ? "Create account" : "Sign in"}
        </button>
        <button type="button" className="quiet" onClick={toggle}>
          {creating ? "Have an account? Sign in" : "New here? Create an account"}
        </button>
      </form>
    </main>
  );
}

function ThemePicker() {
  const { settings, update } = useSettings();
  return (
    <select className="quiet theme" aria-label="Theme" value={settings.theme} onChange={(e) => update({ theme: e.target.value as Theme })}>
      <option value="system">System theme</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  );
}

/** Says when changes are still waiting to reach the server; silent when all is well. */
function SyncBadge() {
  const api = useApi();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  useEffect(() => {
    void api.syncStatus?.().then(setStatus);
    return api.onEvent((e) => e.kind === "status" && setStatus(e.status));
  }, [api]);
  if (!status || status.online) return null;
  const waiting = status.pending === 1 ? "1 change waiting" : `${status.pending} changes waiting`;
  return (
    <button type="button" className="quiet sync-badge" title="Click to try again" onClick={() => void api.sync().catch(() => {})}>
      Offline{status.pending > 0 ? ` · ${waiting}` : ""}
    </button>
  );
}

/** Signed-in shell: account bar and the planner. */
function Shell({ email, serverUrl, onSignOut }: { email: string; serverUrl: string; onSignOut: () => void }) {
  const [tokens, setTokens] = useState(false);
  const closeTokens = useCallback(() => setTokens(false), []);
  const [preferences, setPreferences] = useState(false);
  const openPreferences = useCallback(() => setPreferences(true), []);
  const closePreferences = useCallback(() => setPreferences(false), []);
  return (
    <div className="shell">
      <header className="topbar">
        <SyncBadge />
        <span className="account">{email}</span>
        <ThemePicker />
        <button type="button" className="quiet" onClick={() => setTokens(true)}>
          MCP tokens
        </button>
        <button type="button" className="quiet" onClick={openPreferences}>
          Settings
        </button>
        <button type="button" className="quiet" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <Planner onOpenSettings={openPreferences} />
      {preferences && <Preferences onClose={closePreferences} />}
      {tokens && <TokenManager serverUrl={serverUrl} onClose={closeTokens} />}
    </div>
  );
}
