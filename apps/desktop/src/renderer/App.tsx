import { createContext, useCallback, useContext, useEffect, useState, type FormEvent } from "react";
import { today } from "@todo/core";
import type { Bridge, SessionInfo } from "../shared/api.ts";

// Session gate: sign-in screen or the signed-in shell. Views (ticket 09) go inside `Shell`.

const ApiContext = createContext<Bridge | null>(null);

/** The `window.todo` bridge (injected so tests can pass a fake). */
export function useApi(): Bridge {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi outside <App>");
  return api;
}

/** Runs `query` now and again after every change event; `deps` re-run it too. */
export function useLiveQuery<T>(query: (api: Bridge) => Promise<T>, deps: unknown[]): T | undefined {
  const api = useApi();
  const [value, setValue] = useState<T>();
  const run = useCallback(query, deps);
  useEffect(() => {
    let current = true;
    const refresh = () => void run(api).then((v) => current && setValue(v));
    refresh();
    const off = api.onEvent((e) => e.kind === "changed" && refresh());
    return () => {
      current = false;
      off();
    };
  }, [api, run]);
  return value;
}

export function App({ api }: { api: Bridge }) {
  const [session, setSession] = useState<SessionInfo | null>(null);

  useEffect(() => {
    const refresh = () => void api.session().then(setSession);
    refresh();
    return api.onEvent((e) => e.kind === "signed-out" && refresh());
  }, [api]);

  return (
    <ApiContext.Provider value={api}>
      {session === null ? null : session.signedIn ? (
        <Shell email={session.email} onSignOut={() => void api.signOut().then(() => api.session().then(setSession))} />
      ) : (
        <SignIn onSignedIn={() => void api.session().then(setSession)} />
      )}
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

/** Signed-in shell. Placeholder content until the views land (ticket 09). */
function Shell({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const day = today(new Date());
  const todos = useLiveQuery((api) => api.todosBetween(day, day), [day]);
  return (
    <div className="shell">
      <header className="topbar">
        <span>{email}</span>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <main>
        <h2>Today</h2>
        <ul>
          {todos?.map((t) => (
            <li key={t.id} className={t.done ? "done" : undefined}>
              {t.start_time && <time>{t.start_time} </time>}
              {t.title}
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
