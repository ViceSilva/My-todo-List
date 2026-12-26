import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { MCP_TOKEN_MAX_DAYS, addDays, today } from "@todo/core";
import type { McpToken, NewMcpToken } from "./session.ts";
import { useApi } from "./hooks.ts";
import { useTheme } from "./theme.ts";
import { Btn, DateField, ErrorText, Field, Hint, Input, Row, Sheet } from "./ui.tsx";

// Create, check, re-date and delete the tokens that let Claude (the MCP server) use this account.
// A token's secret is shown once, right after it is created; the server keeps only its hash.

const DEFAULT_DAYS = 90;

export function TokenManager({ serverUrl, onClose }: { serverUrl: string; onClose: () => void }) {
  const api = useApi();
  const { c } = useTheme();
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
  useEffect(() => void reload(), [reload]);

  async function add() {
    setError(null);
    setBusy(true);
    const r = await api.createToken(name.trim(), expiresOn);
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
    <Sheet title="MCP tokens" onClose={onClose}>
      <Hint>A token lets Claude read and change your todos through the MCP server. Each one works until its expiry date.</Hint>
      {created && <CreatedToken token={created} serverUrl={serverUrl} onDismiss={() => setCreated(null)} />}
      {error && <ErrorText>{error}</ErrorText>}
      {tokens === null ? (
        !error && <Hint>Loading…</Hint>
      ) : tokens.length === 0 ? (
        <Hint>No tokens yet.</Hint>
      ) : (
        tokens.map((t) => <TokenRow key={t.id} token={t} limits={limits} onChanged={reload} onError={setError} onDelete={() => void remove(t.id)} />)
      )}
      <View style={{ gap: 12, paddingTop: 8, borderTopWidth: 1, borderTopColor: c.line }}>
        <Field label="Name">
          <Input placeholder="e.g. Claude Code on my laptop" maxLength={100} value={name} onChangeText={setName} />
        </Field>
        <Field label="Expires on">
          <DateField label="Expires on" value={expiresOn} onChange={setExpiresOn} min={limits.min} max={limits.max} />
        </Field>
        <Btn label="Create token" disabled={busy || !name.trim() || expiresOn < limits.min || expiresOn > limits.max} onPress={() => void add()} />
      </View>
      <Row>
        <View style={{ flex: 1 }} />
        <Btn label="Done" kind="primary" onPress={onClose} />
      </Row>
    </Sheet>
  );
}

type Limits = { min: string; max: string };

function TokenRow({ token, limits, onChanged, onError, onDelete }: {
  token: McpToken; limits: Limits; onChanged: () => Promise<void>; onError: (message: string | null) => void; onDelete: () => void;
}) {
  const api = useApi();
  const { c } = useTheme();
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
    <View style={{ gap: 8, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <Text style={{ color: c.text, fontSize: 16, fontWeight: "600" }}>{token.name}</Text>
      <Hint>Created {formatDay(token.created_at)} · {used ? `last used ${formatDay(token.last_used_at)}` : "never used"}</Hint>
      {token.expired && <Text style={{ color: c.danger, fontSize: 12 }}>Expired. Pick a new date to use it again.</Text>}
      <Row>
        <View style={{ flex: 1 }}>
          <DateField label={`Expiry of ${token.name}`} value={date} onChange={setDate} min={limits.min} max={limits.max} />
        </View>
        <Btn label="Save" accessibilityLabel={`Save expiry of ${token.name}`} disabled={date === token.expires_on || date < limits.min || date > limits.max} onPress={() => void save()} />
      </Row>
      <Row>
        {confirming ? (
          <>
            <Btn label="Delete it" kind="danger" accessibilityLabel={`Confirm delete ${token.name}`} onPress={onDelete} />
            <Btn label="Keep" kind="quiet" onPress={() => setConfirming(false)} />
          </>
        ) : (
          <Btn label="Delete" kind="danger" accessibilityLabel={`Delete ${token.name}`} onPress={() => setConfirming(true)} />
        )}
      </Row>
    </View>
  );
}

function CreatedToken({ token, serverUrl, onDismiss }: { token: NewMcpToken; serverUrl: string; onDismiss: () => void }) {
  const { c } = useTheme();
  const [copied, setCopied] = useState<"token" | "command" | null>(null);
  const command = `claude mcp add todo --scope user -e TODO_SERVER_URL=${serverUrl} -e TODO_TOKEN=${token.token} -- node <path to todo-app>/apps/mcp/src/index.ts`;
  const copy = (what: "token" | "command", text: string) => void Clipboard.setStringAsync(text).then(() => setCopied(what));
  return (
    <View accessibilityLabel="New token" style={{ gap: 10, padding: 12, borderWidth: 1, borderColor: c.accent, borderRadius: 6 }}>
      <Text style={{ color: c.text, fontSize: 14 }}><Text style={{ fontWeight: "600" }}>Copy your token now.</Text> It is shown only this once.</Text>
      <Text selectable accessibilityLabel="Token secret" style={{ color: c.text, fontFamily: "monospace", fontSize: 12 }}>{token.token}</Text>
      <Row style={{ flexWrap: "wrap", gap: 8 }}>
        <Btn label={copied === "token" ? "Copied" : "Copy token"} onPress={() => copy("token", token.token)} />
        <Btn label={copied === "command" ? "Copied" : "Copy Claude Code command"} onPress={() => copy("command", command)} />
        <Btn label="I saved it" kind="quiet" onPress={onDismiss} />
      </Row>
    </View>
  );
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
