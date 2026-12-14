import { buildApp } from "./app.ts";
import { createPool } from "./db.ts";
import { migrate } from "./migrate.ts";
import { startNightly } from "./nightly.ts";
import { seriesHook } from "./series.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set (see apps/server/.env.example).");
  process.exit(1);
}

const pool = createPool(databaseUrl);
await migrate(pool);

const app = await buildApp({
  pool,
  logger: {
    serializers: {
      // Keep a request's log line short however long the URL is.
      req: (req) => ({ method: req.method, url: req.url?.slice(0, 200), remoteAddress: req.ip }),
    },
  },
  trustProxy: process.env.TRUST_PROXY === "true",
  signupCode: process.env.SIGNUP_CODE || undefined,
  onSeriesOp: seriesHook(),
});
await app.listen({ host: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 3000) });
const stopNightly = startNightly(pool, {
  syncHub: app.syncHub,
  onError: (err) => app.log.error({ err }, "nightly job failed"),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    stopNightly();
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
