import { useEffect, useState, type FormEvent } from "react";
import type { Bridge, SessionInfo } from "../shared/api.ts";
import { ApiContext, useApi } from "./hooks.ts";
import { Planner } from "./Planner.tsx";

// Session gate: sign-in screen or the signed-in shell with the planner.

export { useApi, useLiveQuery } from "./hooks.ts";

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

/** Signed-in shell: account bar and the planner. */
function Shell({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  return (
    <div className="shell">
      <header className="topbar">
        <span className="account">{email}</span>
        <button type="button" className="quiet" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <Planner />
    </div>
  );
}
