import { defineConfig } from "vitest/config";

// Postgres-backed test files share one database and reset it, so they run one at a time.
export default defineConfig({ test: { fileParallelism: false } });
