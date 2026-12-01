import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Bridge, SessionInfo } from "../shared/api.ts";
import { ApiContext, useApi } from "./hooks.ts";
import type { Settings, Theme } from "../shared/settings.ts";
import { Planner } from "./Planner.tsx";
import { SettingsContext, useSettings } from "./settings.ts";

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

  // "system" follows the OS (prefers-color-scheme); light/dark force it (styles.css).
  const theme = settings?.theme;
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light" || theme === "dark") root.setAttribute("data-theme", theme);
    else root.removeAttribute("data-theme");
  }, [theme]);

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
          <Shell email={session.email} onSignOut={() => void api.signOut().then(() => api.session().then(setSession))} />
        ) : (
          <SignIn onSignedIn={() => void api.session().then(setSession)} />
        )}
      </SettingsContext.Provider>
    </ApiContext.Provider>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const api = useApi();
  const [serverUrl, setServerUrl] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const result = await api.signIn({ serverUrl, email, password });
    setBusy(false);
    if (result.ok) return onSignedIn();
    setError(result.error);
    setPassword("");
  }

  return (
    <main className="signin">
      <form onSubmit={submit} className="signin-form">
        <h1>Sign in</h1>
        <label>
          Server URL
          <input type="url" required placeholder="https://todo.example.com" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />
        </label>
        <label>
          Email
          <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy}>
          Sign in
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

/** Signed-in shell: account bar and the planner. */
function Shell({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  return (
    <div className="shell">
      <header className="topbar">
        <span className="account">{email}</span>
        <ThemePicker />
        <button type="button" className="quiet" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <Planner />
    </div>
  );
}
