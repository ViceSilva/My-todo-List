import { openDatabaseAsync } from "expo-sqlite";
import type { Db } from "./storage.ts";

/** The app's database file, over expo-sqlite. */
export async function openExpoDb(name = "todo.db"): Promise<Db> {
  const db = await openDatabaseAsync(name);
  await db.execAsync("PRAGMA journal_mode = WAL");
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => void (await db.runAsync(sql, params)),
    all: (sql, params = []) => db.getAllAsync(sql, params),
  };
}
