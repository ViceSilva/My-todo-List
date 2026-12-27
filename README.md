# Todo

Weekly todo planner: an Electron desktop app with an offline copy, synced through a small Node + Postgres server.
Spec and architecture: `docs/architecture.md`, `GLOSSARY.md` and the ADRs in `docs/adr/`.

```
packages/core   shared zod schemas, Chile dates, sort keys, recurrence, client sync engine (push, pull, WebSocket)
apps/server     Fastify API, auth, sync + conflict rules, series generation, nightly rollover
apps/desktop    Electron + React; local SQLite (better-sqlite3) + outbox; NSIS installer + auto-update
apps/mcp        MCP server (stdio) so Claude can read and change the planner like the app does
deploy/         production docker compose: Postgres, server, Caddy (HTTPS + HSTS), nightly pg_dump
```

## Using the app

**Quick add.** Add marks while typing a todo; anything that isn't a mark stays in the title.

| Mark | Sets | Examples |
| ---- | ---- | -------- |
| `@` | start time | `@15:30`, `@7`, `@5pm` |
| `~` | duration | `~45m`, `~1h30` |
| `#` | category (the start of its name is enough) | `#work` |
| `>` | day | `>fri`, `>mañana`, `>+3`, `>+2w`, `>next`, `>25/12`, `>backlog` |

`Gym @7:30 ~1h #health >fri` does all four. Pasting several lines adds one todo per line. A todo written as
`# Morning` is a section heading and `---` is a divider. `Ctrl+Alt+Space` opens a quick-add box over any program
while the app is running.

**Views.** The tabs above the week show only the categories you choose: make a Personal view with Home and Sports, a
Food view with only food, and so on. `+ New view` creates one, double-click a tab to edit it, right-click to reorder,
and `Alt+1`…`Alt+9` switch (`Alt+0` shows everything). A todo added inside a view takes its first category. Views are
kept on this computer.

**Around the week.** `Ctrl+K` searches every todo, jumps to a date or runs a command. Right-click a todo or a day
for its actions. `Ctrl+Z` undoes. There is also a month calendar (`G`), a week review you can copy as text (`R`) and
a 25-minute focus timer (`F`). Press `Ctrl+Shift+?` for every shortcut.

**Settings** (top bar): accent color, spacing, ruled lines, reminders when a timed todo starts, the global quick-add
key, keep running in the tray, start with Windows, and a Markdown or JSON backup.

## Develop

Needs Node 24+ (the server and scripts run `.ts` files directly), pnpm 10 and Docker. Windows for the desktop installer.

```sh
pnpm install
docker compose -f docker-compose.dev.yml up -d          # Postgres on :5432 (user/password/db: todo)
cp apps/server/.env.example apps/server/.env
pnpm --filter server create-user you@example.com        # prompts for a password (12+ chars)
pnpm dev:server                                          # http://localhost:3000
pnpm dev:desktop                                         # sign in with server http://localhost:3000
```

Server environment (`apps/server/.env`, read by `dev` and `create-user`):

| Variable       | Default     | Meaning                                                        |
| -------------- | ----------- | -------------------------------------------------------------- |
| `DATABASE_URL` | (required)  | Postgres connection string; migrations run at startup          |
| `HOST`         | `127.0.0.1` | Listen address                                                 |
| `PORT`         | `3000`      | Listen port                                                    |
| `TRUST_PROXY`  | `false`     | `true` only behind Caddy, so rate limiting sees the client IP |
| `SIGNUP_CODE`  | (unset)     | Invite code required to create an account; unset disables sign-up |

The desktop app's `better-sqlite3` needs a build for Electron's ABI. `dev`, `build` and `dist` fetch the prebuilt
binary into `apps/desktop/native/electron/` first (`pnpm --filter desktop native` does just that step), while
`node_modules` keeps the Node build for the tests. If `node_modules/electron/dist` is missing after install, run
`node node_modules/electron/install.js` in `apps/desktop`.

## Android

`apps/mobile` is an Expo (React Native) app with the day view only: the same todos, backlog, categories, series, filter,
hide-done, theme, offline sync and MCP tokens as the desktop, on the shared `packages/core` sync engine. It signs in to
`https://vice.rat00lis.com` unless `EXPO_PUBLIC_SERVER_URL` says otherwise.

```sh
pnpm dev:mobile                                  # Metro; open on a phone with a dev build or on an emulator
pnpm --filter @todo/mobile exec expo run:android # local debug build (needs the Android SDK from Android Studio, and a JDK)
pnpm --filter @todo/mobile exec eas build -p android --profile preview   # installable APK built in Expo's cloud
```

## Test

```sh
pnpm test                     # all packages; server Postgres tests are skipped
pnpm typecheck
```

The server's Postgres tests run when `DATABASE_URL` is set. They **drop and recreate the `public` schema**, so point
them at a throwaway database, not your dev one:

```sh
docker compose -f docker-compose.dev.yml exec postgres createdb -U todo todo_test
DATABASE_URL=postgres://todo:todo@localhost:5432/todo_test pnpm test
```

Desktop tests run in plain Node (SQLite in memory, fake server, jsdom for the UI); no Electron needed. The MCP tests
use the same `DATABASE_URL` (they run the real server), which is why `pnpm test` runs one package at a time.

## Claude (MCP)

`apps/mcp` is an MCP server that gives Claude the app's actions: list todos (by date range or backlog), categories
and series; create, edit, move, tick off and delete todos; create, edit and delete categories and repeating series.
It signs in as its own device, so it shows in the session list and can be revoked on its own.

1. Create a token in the desktop app: **MCP tokens** in the top bar, give it a name and an expiry date, then
   **Create token**. The secret is shown once, with a button that copies the whole `claude mcp add` command.
   There you can also see when each token was last used, change its expiry date (an expired token works again once
   you move its date) and delete it. Tokens last at most a year from today; using one does not extend it.

   Without the app, the command line still works (prompts for your password; the token is printed on stdout).
   It signs in as a regular device session, which slides its expiry on every use:

   ```sh
   pnpm --filter @todo/mcp login https://api.example.com you@example.com
   ```

2. Register it with Claude Code (the login command prints this line with your paths filled in):

   ```sh
   claude mcp add todo --scope user -e TODO_SERVER_URL=https://api.example.com -e TODO_TOKEN=<token> -- node C:/path/to/todo-app/apps/mcp/src/index.ts
   ```

   For Claude Desktop, add the same command, args and env under `mcpServers.todo` in `claude_desktop_config.json`.

Then ask Claude things like "add 'call the bank' to Friday" or "move everything left from today to tomorrow".
Dates follow the app's time zone (America/Santiago). If a token leaks, delete it under **MCP tokens**
(or `GET /auth/tokens` and `DELETE /auth/tokens/:id`; a command-line login is listed under `/auth/sessions`).
MCP tokens can't manage sessions or tokens themselves, so a leaked one can't mint a replacement.

## Deploy

Server (one instance only: the nightly scheduler runs in-process):

1. Point a DNS name (e.g. `api.example.com`) at your server.
2. On the server: clone the repo, `cd deploy && cp .env.example .env`, set `API_DOMAIN` and `POSTGRES_PASSWORD`,
   then `docker compose up -d --build`. Caddy gets the TLS certificate.
3. Create accounts: set `SIGNUP_CODE` in `deploy/.env` and share it, so people can use "Create an account" in the desktop app.
   Or create one from the shell (prompts for the password):
   `docker compose exec server node apps/server/src/cli/createUser.ts you@example.com`
4. Copy `deploy/backups/` off-site on a schedule (`pg_dump` writes there nightly at 02:30 Chile time, 14 days kept).

Desktop installer:

```sh
pnpm --filter desktop dist    # -> apps/desktop/dist/Todo Setup <version>.exe (not published)
```

To ship an update through GitHub Releases (installed apps check for it at startup and install on quit):

1. Once: set `build.publish.owner` (and `repo`) in `apps/desktop/package.json`; `owner` is a placeholder.
2. Bump `version` in `apps/desktop/package.json`.
3. `GH_TOKEN=<token with repo scope> pnpm --filter desktop dist --publish always` uploads the installer,
   blockmap and `latest.yml` to a draft release; publish the release on GitHub.

The installer is unsigned, so Windows SmartScreen warns on first install.
