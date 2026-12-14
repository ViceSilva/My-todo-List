import { createHash, randomBytes } from "node:crypto";
import argon2 from "argon2";
import type pg from "pg";

/** Sessions are long-lived so offline devices stay signed in; each use extends them. */
export const SESSION_TTL_DAYS = 365;

export const hashPassword = (password: string) => argon2.hash(password, { type: argon2.argon2id });

export const verifyPassword = (hash: string, password: string) => argon2.verify(hash, password);

/** A dummy hash so unknown emails cost the same as wrong passwords. */
let dummyHash: Promise<string> | undefined;
export const dummyPasswordHash = () => (dummyHash ??= hashPassword(randomBytes(16).toString("hex")));

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Creates a session and returns its token. Only the token's hash is stored. */
export async function createSession(pool: pg.Pool, userId: string, deviceName: string | null): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, device_name, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(days => $4))`,
    [userId, hashToken(token), deviceName, SESSION_TTL_DAYS],
  );
  return token;
}

export interface SessionUser {
  sessionId: string;
  userId: string;
  email: string;
  kind: "device" | "mcp";
}

/** Resolves a live (unrevoked, unexpired) session. Device sessions slide their expiry forward; MCP tokens keep theirs. */
export async function authenticate(pool: pg.Pool, token: string): Promise<SessionUser | null> {
  const { rows } = await pool.query<SessionUser>(
    `UPDATE sessions s
        SET last_used_at = now(),
            expires_at = CASE WHEN s.kind = 'device' THEN now() + make_interval(days => $2) ELSE s.expires_at END
       FROM users u
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.id = s.user_id
      RETURNING s.id AS "sessionId", s.user_id AS "userId", u.email, s.kind`,
    [hashToken(token), SESSION_TTL_DAYS],
  );
  return rows[0] ?? null;
}

/** Revokes one of the user's sessions. Returns false if there was no such live session. */
export async function revokeSession(pool: pg.Pool, userId: string, sessionId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
    [sessionId, userId],
  );
  return rowCount === 1;
}

/** Whether the session is still live, without sliding its expiry (for open sockets). */
export async function sessionIsLive(pool: pg.Pool, sessionId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "SELECT 1 FROM sessions WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()",
    [sessionId],
  );
  return rowCount === 1;
}

export async function listSessions(pool: pg.Pool, userId: string) {
  const { rows } = await pool.query<{ id: string; device_name: string | null; created_at: Date; last_used_at: Date }>(
    `SELECT id, device_name, created_at, last_used_at FROM sessions
      WHERE user_id = $1 AND kind = 'device' AND revoked_at IS NULL AND expires_at > now()
      ORDER BY last_used_at DESC`,
    [userId],
  );
  return rows;
}

// ---- MCP tokens: named sessions the user manages from the app ----------------------------

/** The first instant after the Chile date in `$1` (`YYYY-MM-DD`): midnight at the end of that day. */
const END_OF_DAY = "(($1::date + 1)::timestamp AT TIME ZONE 'America/Santiago')";

export interface McpToken {
  id: string;
  name: string;
  created_at: Date;
  last_used_at: Date;
  /** Last valid day (`YYYY-MM-DD`, Chile time). */
  expires_on: string;
  expired: boolean;
}

const TOKEN_COLUMNS = `id, device_name AS name, created_at, last_used_at,
  to_char((expires_at AT TIME ZONE 'America/Santiago' - interval '1 day')::date, 'YYYY-MM-DD') AS expires_on,
  expires_at <= now() AS expired`;

/** Creates an MCP token and returns it; the secret is only known now (only its hash is stored). */
export async function createMcpToken(pool: pg.Pool, userId: string, name: string, expiresOn: string) {
  const secret = randomBytes(32).toString("base64url");
  const { rows } = await pool.query<McpToken>(
    `INSERT INTO sessions (user_id, token_hash, device_name, kind, expires_at)
     VALUES ($2, $3, $4, 'mcp', ${END_OF_DAY})
     RETURNING ${TOKEN_COLUMNS}`,
    [expiresOn, userId, hashToken(secret), name],
  );
  return { ...rows[0]!, token: secret };
}

/** The user's MCP tokens that aren't revoked, expired ones included (their date can be changed). */
export async function listMcpTokens(pool: pg.Pool, userId: string) {
  const { rows } = await pool.query<McpToken>(
    `SELECT ${TOKEN_COLUMNS} FROM sessions WHERE user_id = $1 AND kind = 'mcp' AND revoked_at IS NULL ORDER BY created_at DESC`,
    [userId],
  );
  return rows;
}

/** Changes a token's expiry (this revives an expired one). Returns null if there's no such token. */
export async function setMcpTokenExpiry(pool: pg.Pool, userId: string, id: string, expiresOn: string) {
  const { rows } = await pool.query<McpToken>(
    `UPDATE sessions SET expires_at = ${END_OF_DAY}
      WHERE id = $2 AND user_id = $3 AND kind = 'mcp' AND revoked_at IS NULL
      RETURNING ${TOKEN_COLUMNS}`,
    [expiresOn, id, userId],
  );
  return rows[0] ?? null;
}

/** Revokes one of the user's MCP tokens. Returns false if there was no such token. */
export async function revokeMcpToken(pool: pg.Pool, userId: string, id: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND kind = 'mcp' AND revoked_at IS NULL",
    [id, userId],
  );
  return rowCount === 1;
}
