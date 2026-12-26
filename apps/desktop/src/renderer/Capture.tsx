import { useEffect, useState, type FormEvent } from "react";
import { keyAfter, type Category } from "@todo/core";
import type { Bridge, SessionInfo } from "../shared/api.ts";
import type { Settings } from "../shared/settings.ts";
import { ApiContext, useApi, useLiveQuery } from "./hooks.ts";
import { useAppearance } from "./appearance.ts";
import { useClock } from "./clock.ts";
import { Hint } from "./Columns.tsx";
import { parseQuickAdd } from "./quickAdd.ts";
import { endKey } from "./planner.ts";

// The window Ctrl+Alt+Space opens over other programs: type, press Enter, carry on.

export function Capture({ api }: { api: Bridge }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  useEffect(() => {
    void api.loadSettings().then(setSettings);
    void api.session().then(setSession);
  }, [api]);
  useAppearance(settings);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && void api.closeCapture();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [api]);

  return (
    <ApiContext.Provider value={api}>
      <main className="capture">{session && (session.signedIn ? <CaptureForm /> : <p>Sign in to Todo first.</p>)}</main>
    </ApiContext.Provider>
  );
}

function CaptureForm() {
  const api = useApi();
  const { today } = useClock();
  const categories: Category[] = useLiveQuery((a) => a.categories(), []) ?? [];
  const [text, setText] = useState("");
  const [added, setAdded] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const { date = today, ...fields } = parseQuickAdd(text, categories, today);
      const column = date === null ? await api.backlog() : await api.todosBetween(date, date);
      await api.createTodo({ ...fields, date, sort_key: column.length ? endKey(column, date !== null) : keyAfter(null) });
      setText("");
      setError(null);
      if (keep) setAdded((n) => n + 1);
      else await api.closeCapture();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <input
        aria-label="Quick add"
        placeholder="What needs doing?"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => setKeep(e.shiftKey)}
      />
      {text && <Hint text={text} today={today} />}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <p className="hint">
        {added > 0 && `${added} added · `}Enter adds to today · Shift+Enter adds another · @time ~30m #category &gt;fri · Esc closes
      </p>
    </form>
  );
}
