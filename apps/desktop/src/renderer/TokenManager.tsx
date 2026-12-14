import { useCallback, useEffect, useState, type FormEvent } from "react";
import { MCP_TOKEN_MAX_DAYS, addDays, today } from "@todo/core";
import type { McpToken, NewMcpToken } from "../shared/api.ts";
import { useApi } from "./hooks.ts";

// Create, check, re-date and delete the tokens that let Claude (the MCP server) use this account.
// A token's secret is shown once, right after it is created; the server keeps only its hash.

const DEFAULT_DAYS = 90;

export function TokenManager({ serverUrl, onClose }: { serverUrl: string; onClose: () => void }) {
  const api = useApi();
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<NewMcpToken | null>(null);
  const [name, setName] = useState("");
  const [expiresOn, setExpiresOn] = useState(() => addDays(today(new Date()), DEFAULT_DAYS));
  const [busy, setBusy] = useState(false);
  const limits = { min: today(new Date()), max: addDays(today(new Date()), MCP_TOKEN_MAX_DAYS) };

  const reload = useCallback(async () => {
    const r = await api.listTokens();
    if (r.ok) setTokens(r.value);
    else setError(r.error);
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const r = await api.createToken({ name: name.trim(), expiresOn });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setCreated(r.value);
    setName("");
    void reload();
  }

  async function remove(id: string) {
    setError(null);
    const r = await api.deleteToken(id);
    if (!r.ok) setError(r.error);
    if (created?.id === id) setCreated(null);
    void reload();
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="editor tokens" role="dialog" aria-modal="true" aria-label="MCP tokens">
        <h2>MCP tokens</h2>
        <p className="hint">A token lets Claude read and change your todos through the MCP server. Each one works until its expiry date.</p>

        {created && <CreatedToken token={created} serverUrl={serverUrl} onDismiss={() => setCreated(null)} />}

        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}

        {tokens === null ? (
          !error && <p className="hint">Loading…</p>
        ) : tokens.length === 0 ? (
          <p className="hint">No tokens yet.</p>
        ) : (
          <ul className="token-list">
            {tokens.map((t) => (
              <TokenRow key={t.id} token={t} limits={limits} onChanged={reload} onError={setError} onDelete={() => void remove(t.id)} />
            ))}
          </ul>
        )}

        <form className="token-new" onSubmit={add}>
          <label>
            Name
            <input placeholder="e.g. Claude Code on my laptop" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Expires on
            <input type="date" required min={limits.min} max={limits.max} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
          </label>
          <button type="submit" disabled={busy || !name.trim() || !inRange(expiresOn, limits)}>
            Create token
          </button>
        </form>

        <div className="actions">
          <span className="spacer" />
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

type Limits = { min: string; max: string };
const inRange = (date: string, { min, max }: Limits) => date >= min && date <= max;

function TokenRow({
  token,
  limits,
  onChanged,
  onError,
  onDelete,
}: {
  token: McpToken;
  limits: Limits;
  onChanged: () => Promise<void>;
  onError: (message: string | null) => void;
  onDelete: () => void;
}) {
  const api = useApi();
  const [date, setDate] = useState(token.expires_on);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setDate(token.expires_on), [token.expires_on]);

  async function save() {
    onError(null);
    const r = await api.setTokenExpiry(token.id, date);
    if (!r.ok) onError(r.error);
    await onChanged();
  }

  const used = new Date(token.last_used_at) > new Date(token.created_at);
  return (
    <li className="token-row">
      <div className="token-info">
        <strong>{token.name}</strong>
        <span className="hint">
          Created {formatDay(token.created_at)} · {used ? `last used ${formatDay(token.last_used_at)}` : "never used"}
        </span>
        {token.expired && <span className="badge-expired">Expired. Pick a new date to use it again.</span>}
      </div>
      <input type="date" aria-label={`Expiry of ${token.name}`} min={limits.min} max={limits.max} value={date} onChange={(e) => setDate(e.target.value)} />
      <button type="button" aria-label={`Save expiry of ${token.name}`} disabled={date === token.expires_on || !inRange(date, limits)} onClick={() => void save()}>
        Save
      </button>
      {confirming ? (
        <>
          <button type="button" className="danger" aria-label={`Confirm delete ${token.name}`} onClick={onDelete}>
            Delete it
          </button>
          <button type="button" className="quiet" onClick={() => setConfirming(false)}>
            Keep
          </button>
        </>
      ) : (
        <button type="button" className="danger quiet" aria-label={`Delete ${token.name}`} onClick={() => setConfirming(true)}>
          Delete
        </button>
      )}
    </li>
  );
}

function CreatedToken({ token, serverUrl, onDismiss }: { token: NewMcpToken; serverUrl: string; onDismiss: () => void }) {
  const [copied, setCopied] = useState<"token" | "command" | null>(null);
  const command = `claude mcp add todo --scope user -e TODO_SERVER_URL=${serverUrl} -e TODO_TOKEN=${token.token} -- node <path to todo-app>/apps/mcp/src/index.ts`;

  function copy(what: "token" | "command", text: string) {
    void navigator.clipboard.writeText(text).then(() => setCopied(what));
  }

  return (
    <section className="token-created" aria-label="New token">
      <p>
        <strong>Copy your token now.</strong> It is shown only this once.
      </p>
      <code aria-label="Token secret">{token.token}</code>
      <div className="actions">
        <button type="button" onClick={() => copy("token", token.token)}>
          {copied === "token" ? "Copied" : "Copy token"}
        </button>
        <button type="button" onClick={() => copy("command", command)}>
          {copied === "command" ? "Copied" : "Copy Claude Code command"}
        </button>
        <span className="spacer" />
        <button type="button" className="quiet" onClick={onDismiss}>
          I saved it
        </button>
      </div>
    </section>
  );
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
