import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { randomUUID } from "node:crypto";
import { migrate } from "./migrate.ts";
import { DATABASE_URL, freshDb } from "./testDb.ts";

describe.skipIf(!DATABASE_URL)("migrations", () => {
  let pool: pg.Pool;
  let userId: string;
  beforeAll(async () => {
    pool = await freshDb();
    const { rows } = await pool.query("INSERT INTO users (email, password_hash) VALUES ('a@b.c', 'x') RETURNING id");
    userId = rows[0].id;
  });
  afterAll(() => pool?.end());

  it("creates all seven tables", async () => {
    const { rows } = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
    );
    expect(rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining(["categories", "job_runs", "processed_ops", "series", "sessions", "todos", "users"]),
    );
  });

  it("is safe to run again", async () => {
    await expect(migrate(pool)).resolves.toBeUndefined();
  });

  it("allows an instance to be created only once per (series_id, series_date)", async () => {
    const seriesId = randomUUID();
    await pool.query(
      `INSERT INTO series (id, user_id, seq, title, rule_type, weekdays, start_date)
       VALUES ($1, $2, nextval('sync_seq'), 'Gym', 'daily', '{}', '2026-12-01')`,
      [seriesId, userId],
    );
    const insert = () =>
      pool.query(
        `INSERT INTO todos (id, user_id, seq, title, sort_key, series_id, series_date, date)
         VALUES ($1, $3, nextval('sync_seq'), 'Gym', 'a0', $2, '2026-12-02', '2026-12-02')`,
        [randomUUID(), seriesId, userId],
      );
    await insert();
    await expect(insert()).rejects.toThrow(/duplicate key/);
  });

  it("turns old plain-number field versions into server-written entries", async () => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO todos (id, user_id, seq, title, sort_key, version, field_versions)
       VALUES ($1, $2, nextval('sync_seq'), 'Old', 'a0', 3, '{"title": 2, "done": 3}')`,
      [id, userId],
    );
    await pool.query("DELETE FROM schema_migrations WHERE name = '003_field_version_writers.sql'");
    await migrate(pool);
    const { rows } = await pool.query("SELECT field_versions FROM todos WHERE id = $1", [id]);
    expect(rows[0].field_versions).toEqual({ title: { version: 2, by: "server" }, done: { version: 3, by: "server" } });
    await pool.query("DELETE FROM todos WHERE id = $1", [id]);
  });

  it("orders sort_key bytewise", async () => {
    for (const k of ["a", "B", "Zz", "a0"]) {
      await pool.query(
        `INSERT INTO todos (id, user_id, seq, title, sort_key) VALUES ($1, $3, nextval('sync_seq'), 't', $2)`,
        [randomUUID(), k, userId],
      );
    }
    const { rows } = await pool.query(
      `SELECT sort_key FROM todos WHERE series_id IS NULL ORDER BY sort_key`,
    );
    expect(rows.map((r) => r.sort_key)).toEqual(["B", "Zz", "a", "a0"]);
  });
});
