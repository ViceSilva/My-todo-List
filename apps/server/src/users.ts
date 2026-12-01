import type pg from "pg";
import { hashPassword } from "./auth.ts";

/** Creates the app's single account. There is no public sign-up. */
export async function createUser(pool: pg.Pool, email: string, password: string): Promise<string> {
  const { rows: existing } = await pool.query("SELECT 1 FROM users LIMIT 1");
  if (existing.length > 0) throw new Error("A user already exists; this app has a single account.");
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id",
    [email.trim(), await hashPassword(password)],
  );
  return rows[0]!.id;
}

export async function findUserByEmail(pool: pg.Pool, email: string) {
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE lower(email) = lower($1)",
    [email.trim()],
  );
  return rows[0] ?? null;
}
