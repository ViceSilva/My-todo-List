# Todo

Weekly todo planner: an Electron desktop app with an offline copy, synced through a small Node + Postgres server.
Spec and architecture: the "Todo App — Product Spec" doc (tabs: Tab 1, Architecture, App design).

```
packages/core   shared zod schemas, Chile dates, sort keys, sync engine (push, pull, rebase, WebSocket)
apps/server     Fastify API, conflict rules, series + nightly rollover, auth
apps/desktop    Electron + React; local SQLite (node:sqlite) + outbox
deploy/         docker compose: Postgres, server, Caddy (HTTPS + HSTS), nightly pg_dump
```

## Develop

Needs Node 24+, pnpm 10 and Docker.

```sh
pnpm install
docker compose -f docker-compose.dev.yml up -d          # Postgres on :5432
cp apps/server/.env.example apps/server/.env
PASSWORD='a long password' pnpm --filter server create-user you@example.com
pnpm dev:server                                          # http://localhost:3000
pnpm dev:desktop                                         # sign in with server http://localhost:3000
```

Tests: `DATABASE_URL=postgres://todo:todo@localhost:5432/todo pnpm test` (without `DATABASE_URL` the Postgres tests are skipped).

## Deploy

1. Point a DNS name (e.g. `api.example.com`) at your server.
2. On the server: clone the repo, create `deploy/.env` with `POSTGRES_PASSWORD=...` and `API_DOMAIN=api.example.com`, then `cd deploy && docker compose up -d`.
3. Create the account: `docker compose exec -e PASSWORD='...' server node src/cli.ts create-user you@example.com`.
4. Copy `deploy/backups/` off-site on a schedule (the dumps land there nightly).

Desktop installer: set `build.publish.owner` in `apps/desktop/package.json` to your GitHub user, then
`pnpm --filter desktop dist` (with `GH_TOKEN` set to publish a release; installed apps update themselves from it).
