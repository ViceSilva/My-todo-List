import type pg from "pg";
import { createPool } from "./db.ts";
import { migrate } from "./migrate.ts";

export const DATABASE_URL = process.env.DATABASE_URL;

/** Fresh, fully migrated database for a test file. Only call when DATABASE_URL is set. */
export async function freshDb(): Promise<pg.Pool> {
  const pool = createPool(DATABASE_URL!);
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(pool);
  return pool;
}
