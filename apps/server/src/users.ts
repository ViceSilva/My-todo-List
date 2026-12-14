import type pg from "pg";
import { hashPassword } from "./auth.ts";

export class EmailTakenError extends Error {
  constructor() {
    super("An account with that email already exists.");
  }
}

/** Creates an account. Emails are unique case-insensitively (unique index on lower(email)). */
export async function createUser(pool: pg.Pool, email: string, password: string): Promise<string> {
  try {
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id",
      [email.trim(), await hashPassword(password)],
    );
    return rows[0]!.id;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") throw new EmailTakenError();
    throw err;
  }
}

export async function findUserByEmail(pool: pg.Pool, email: string) {
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE lower(email) = lower($1)",
    [email.trim()],
  );
  return rows[0] ?? null;
}
