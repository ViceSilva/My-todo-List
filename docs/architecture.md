# Architecture

Exported from the "Architecture" tab of the "Todo App — Product Spec" doc on 2026-11-30. The product spec is `Tab 1.md` at the repo root; vocabulary is in `GLOSSARY.md`; decisions in `docs/adr/`.

The plan is a TypeScript monorepo with three parts. A Windows desktop app (Electron + React) keeps a full local copy of your data in SQLite, so it works offline. A Node server with PostgreSQL owns the source of truth and every scheduled job. A push/pull sync protocol connects them, with a WebSocket notifying other devices that something changed. It is sized for one user on one small server.

## At a glance

Devices talk to the server over two channels. HTTPS carries pushes and pulls; the WebSocket only announces that something changed. The nightly job writes through the same tables, so its effects reach devices like any other change.

## Stack

TypeScript runs everywhere, so the client, the server and the future Android app can share types, validation and the sync code.

| Part | Choice | Why |
| --- | --- | --- |
| Repo | pnpm monorepo: `apps/desktop`, `apps/server`, `apps/mobile` (later), `packages/core` | One place for shared types and sync logic |
| Desktop app | Electron + React + Vite, packaged as a Windows installer (electron-builder, NSIS) | One TypeScript codebase; full Node access for SQLite, secure token storage and auto-update |
| Drag and drop | dnd-kit | Handles sorting within columns and moving between them, including to the backlog |
| Local storage (desktop) | SQLite via better-sqlite3, in Electron's main process | Full offline copy; same database engine Android will use |
| Shared core | `packages/core`: types, zod schemas, sync engine, sort keys, date helpers | Written against a storage interface; desktop and Android each plug in their SQLite driver |
| Server | Node.js + Fastify | Light; HTTP and WebSocket in one process |
| Database | PostgreSQL | Transactions for the conflict rules; unique constraints prevent duplicate instances |
| Real-time | WebSocket (`@fastify/websocket`) | The server notifies clients the moment anything changes |
| Scheduler | In-process cron set to `America/Santiago` | Only one server, so no job queue is needed |
| Dates | date-fns + date-fns-tz | Chile observes daylight saving time, so "today" must come from the time zone database, not a fixed UTC−3 offset |
| Android | React Native (Expo) + expo-sqlite | Reuses `packages/core` as is |

**Alternatives considered:** Firebase, Supabase and off-the-shelf sync engines (Replicache, PowerSync) all handle real-time sync. None of them supports the custom rules (delete wins, done wins, then a field-by-field merge) without workarounds, and the server-side jobs would live in a separate place. A small custom protocol is simpler for a single user. For the desktop shell, Tauri is a lighter option than Electron, but it puts the local database behind a Rust layer. Electron keeps everything in TypeScript.

## Data model

The database has seven tables. Every synced table (categories, series, todos) carries the same sync columns.

**Sync columns:**

- `id`: a UUID generated on the client, so todos can be created offline.
- `version`: incremented on every change, including changes made by server jobs.
- `field_versions`: a JSON map from each field to `{version, by}`: the `version` at which it last changed (`done` included) and who changed it (the writer): the device id of the device whose push changed it, changes the server made while applying that push (series propagation, reconciliation, instance tombstones) included, or `server` for the server's own jobs (nightly rollover, window extension). The conflict check compares it with the client's `base_version` and device id, field by field. The device id is a UUID generated once per local database, stored with it, kept across sign-ins and reset only when local data is wiped; it is sent with every push and only names the writer (requests are still authenticated by session).
- `seq`: taken from one global Postgres sequence on every change. This is the pull cursor.
- `deleted_at`: a tombstone. Rows are never hard-deleted, so deletions can sync.

| Table | Key columns | Notes |
| --- | --- | --- |
| `users` | email, password_hash | One row |
| `sessions` | token_hash, kind, expires_at, revoked_at | One row per signed-in device (`kind = 'device'`) or MCP token (`'mcp'`) |
| `categories` | name, color | Deleting one sets `category_id` to null on its todos and series |
| `series` | title, description, start_time, duration_min, category_id, overdue_behavior (default `stay`), rule_type, weekdays[], monthly_ordinal (1–4 or −1 for last), anchor_week, start_date, generated_until | `rule_type` is one of: daily, workdays, weekdays, biweekly, monthly. `anchor_week` is the Monday of the first instance's week |
| `todos` | title, description, start_time, duration_min, category_id, overdue_behavior, date (null = backlog), sort_key, done, series_id, series_date, overridden_fields[], deleted_by | One table for one-off todos and series instances |
| `processed_ops` | op_id, applied_at, result | Makes retried pushes safe to apply twice: a retried op gets its first answer (status, versions, reason) again, verbatim. A one-row `job_runs` table (job name, last_run_date) sits beside it, so the nightly job can catch up after downtime |

**Notes on `todos`:**

- **Instances:** `title` is never null. A series instance stores a copy of the series title, and renaming the series rewrites it on every instance, past and future. `series_id` is nullable, since one-off todos have no series.
- **No duplicates:** a unique index on (`series_id`, `series_date`) means an instance can only ever be created once. A user-deleted instance keeps its tombstone (`deleted_by = user`), which blocks regeneration.
- **Ordering:** `sort_key` is a fractional index (a string that sorts between its neighbours). Two todos can end up with equal keys (two offline devices each add to the end of a day), so the manual order is `(sort_key, id)` everywhere. Dragging a todo rewrites only that todo's row, which keeps conflicts rare; only a drop between two todos with the same key, where the id tiebreak can't place it, also re-keys that tied run.
- **Done state:** `field_versions.done` records the version at which the done state last changed, and who changed it. The conflict check uses it like any other field, with the done-wins rule on top.
- **`overridden_fields`** lists the fields the user has changed on an instance (date, start_time, duration, category, description, overdue_behavior, plus `done` and `sort_key`). Series edits skip the fields they would copy; `done` and `sort_key` are never copied from the series, so they are recorded only to mark the instance as touched, which keeps it through a rule change.

## Sync protocol

Clients never wait for the server. Every edit is applied locally first, queued, pushed when possible, and corrected by the server's answer.

1. **Local write.** The UI writes the change to the local SQLite database and appends an operation to the local outbox. The operation records `op_id`, entity, id, kind (`create`, `update`, `delete` or `set_done`), `base_version` and the changed fields. The screen updates immediately.
2. **Push.** When online, the client sends the outbox in order, with its device id, to `POST /sync/push`. The server applies each operation in a transaction using the rules below and records `op_id`, so a retry is harmless. Operations are removed from the outbox once acknowledged.
3. **Notify.** After any commit, from a push or a server job, the server broadcasts the latest `seq` over the WebSocket to every connected device.
4. **Pull.** When a client sees a `seq` above its cursor, it calls `GET /sync/pull?since=<cursor>` and receives every row changed since then, including tombstones. It overwrites its local rows with them, since the server is the truth, then re-applies any still-pending outbox operations on top for display.
5. **Catch-up.** The client also pushes and then pulls on app start, on reconnect, when the window regains focus, and on a slow periodic timer as a fallback.

**Conflict rules on the server**, per operation:

```text
if op_id already processed      -> skip
create                          -> insert if the id doesn't exist
delete                          -> set deleted_at (always wins)
row already deleted             -> drop the op
stale(f) = fv[f].version > base_version AND fv[f].by != pushing device
set_done:
  not stale(done)               -> done = op.done        (no competing done change)
  else                          -> done = row.done OR op.done   (both changed: done wins)
  applied to an instance        -> add done to overridden_fields
update, for each field f in the op:
  not stale(f)                  -> apply f; for instances, add f to overridden_fields (sort_key too)
  else                          -> drop f (another device or a server job changed it since; its value wins)
  category_id of a deleted category -> null (uncategorized)
then: version += 1, seq = next, fv[f] = {version, by: pushing device} for every field that changed
```

`fv` is the row's `field_versions`. The same rules apply to `todos`, `series` and `categories`. A stale field loses only to a change by another device or a server job, never to the pushing device's own earlier change: an edit queued while the device's previous op on that row was in flight, or after a lost response, a restart or a re-login, keeps the `base_version` it was built from and still applies. Changes made while applying a device's op count as that device's: an offline series edit followed by an edit of one of its instances keeps the instance edit. The nightly jobs (rollover, window extension) also bump `version` and write `fv` (`by: server`) for the fields they change, so a stale edit loses only the fields a job touched: an offline description edit survives rollover moving the todo. Updates that try to change the title of a series instance are rejected.

On the client, an outbox op is marked `sent` (persisted with the outbox) before it is first pushed. Later edits never fold into a sent op, because the server may already have applied it and answers its replay with the stored result.

## Server jobs and series logic

All scheduling runs on the server, inside ordinary database transactions. Each change bumps `seq`, so devices receive the result through normal sync.

**Nightly job:** runs at 00:05 `America/Santiago`. It also runs at server startup if the last run (stored in `job_runs`) is older than today, which covers downtime. Running five minutes after midnight also covers the night Chile springs forward, when 00:00 doesn't exist. Running it twice changes nothing.

1. **Rollover.** Every todo with `date < today`, `done = false`, `overdue_behavior = move_forward` and not deleted gets `date = today` and sort keys above today's existing untimed todos, keeping the moved todos' previous relative order (older date first, then old sort key). Moving to today instead of +1 day handles missed nights correctly.
2. **Window.** For each active series, compute the matching dates from `max(today, generated_until + 1)` through `window_end(today)`, the Sunday of the fourth week after the current week. Insert one instance per date with `ON CONFLICT DO NOTHING`, then update `generated_until`.

**Series changes:** these run when the server applies a series operation from a push, in the same transaction, not in the nightly job.

| Action | What the server does |
| --- | --- |
| Create series | Generates its window immediately |
| Rename | Updates `series.title` and copies the new title to every instance, past and future, done ones included |
| Change a field (time, duration, category, description, overdue behavior) | Copies it to instances with `series_date` ≥ tomorrow that don't list that field in `overridden_fields` |
| Change the rule | Reconciles instances with `series_date` ≥ tomorrow: keeps those that still match, removes those that no longer match only if `overridden_fields` is empty (`deleted_by = system`), and generates missing dates. Instances with any override stay where they are, still in the series. Regeneration can revive a system tombstone but never a user one |
| Delete one instance | Tombstones it with `deleted_by = user`; it is never regenerated |
| Delete series | Tombstones the series and every unfinished instance dated today or later or sitting in the backlog. Done instances and those dated before today are kept |

**Recurrence rules:** these are pure functions of (rule, date range) returning dates, kept in their own module and unit-tested heavily.

- Monthly "2nd Thursday" means the second Thursday on or after the 1st. "Last" counts back from the month's end.
- Biweekly counts whole weeks since `anchor_week` and matches when that count is even.

## Clients

The UI only reads from the local database and only writes through the sync engine. Online or offline, the code path is the same.

**Desktop app layers:**

1. **Views:** `WeekView`, `WorkweekView`, `DayView`, `DayColumn`, `TodoItem`, `Backlog` (collapsible), `ViewBar`, `ViewEditor`, `TodoEditor`, `SeriesEditor`, `ShortcutsHelp`.
2. **State:** SQLite queries per visible date range plus the backlog. They run in the main process and reach the React UI over IPC. After every local write or pull, the main process emits a change event and the UI queries again. The picked view filters the query results in the renderer. UI-only state (layout, date, views, theme) is kept in a small store and saved to a local settings file.
3. **Actions:** functions such as `createTodo`, `moveTodo`, `toggleDone` and `editSeries`. Each writes the local row and the outbox entry together in one SQLite transaction.
4. **Sync engine** (`packages/core`): the outbox, push, pull, the WebSocket client and the rebase step.
5. **Storage adapter:** better-sqlite3 on desktop, implementing an interface defined in `packages/core`.

**Display rules:**

- Within a column, untimed todos are sorted by `sort_key`, followed by timed todos sorted by `start_time`.
- Timed todos aren't draggable within their column.
- In the backlog, every todo is sorted by `sort_key` and is draggable; `start_time` is ignored there.
- Series creates, edits and deletes go through the outbox like any other change, so they work offline. The client shows the series change at once; the instances it adds, moves or removes arrive with the next pull.

**Android (`apps/mobile`):** an Expo app with only the day view (the shown day plus the backlog). It uses the same `packages/core` sync engine with an expo-sqlite storage adapter. Nothing on the server changes. Its session token lives in Android secure storage (expo-secure-store) and its UI settings in expo-sqlite's key-value store. Moving a todo to another day and reordering it are done from the editor (day field, up/down), not by drag and drop.

**MCP server (`apps/mcp`):** lets Claude use the planner through the same actions as the desktop app (todos, categories, series, moves and done state). It is another device with its own session (`Claude (MCP)`, revocable like any other), but online-only: it keeps no local database or outbox. Each tool call pulls first, builds its op on the fresh `version`, pushes and waits for the result, so a rejected or dropped change comes back to Claude as a tool error instead of being undone later. Column order and drop placement come from the same `packages/core` planner functions the desktop uses. Its device id is generated per process.

## Auth, security and deployment

Accounts are created from the desktop sign-in screen (`POST /auth/register`) or the `create-user` CLI. Sign-up needs the server's `SIGNUP_CODE`; with none set, the route does not exist. Each account's data is isolated by `user_id` on every query. See [ADR 0003](adr/0003-multi-user-sign-up-with-invite-code.md).

**Auth:**

- **Passwords:** hashed with Argon2id.
- **Sessions:** login returns a random 256-bit session token. Only its hash is stored in `sessions`.
- **Token delivery:** the desktop app stores the token encrypted with Electron `safeStorage` (Windows DPAPI) and sends it as a bearer header. Android does the same with expo-secure-store (Android Keystore).
- **Session lifetime:** sessions are long-lived so offline devices stay signed in, and they can be revoked per device. Every HTTP and WebSocket request checks the session.
- **MCP tokens:** created, re-dated and deleted from the desktop app (`/auth/tokens`). They are `sessions` rows with `kind = 'mcp'`: a name, a fixed expiry (end of a chosen Chile day, at most 365 days out) that use never slides, and no right to manage sessions or tokens, so a leaked one can't extend itself or mint another.
- **Login protection:** login is rate-limited, and failures get a generic error.

**Hardening:**

- HTTPS only, with HSTS.
- Every request body is validated with zod.
- Every query is scoped to the session's user.
- Electron hardening: context isolation on, Node disabled in the UI, a strict Content Security Policy, and only a narrow IPC API exposed to the UI.
- Dependency updates are automated.

**Deployment:**

- Your personal server, reached through your own domain (DNS points the API subdomain at it), runs Docker Compose with a Caddy reverse proxy (automatic TLS certificates), the Node server and PostgreSQL.
- The desktop app ships as a Windows installer on GitHub Releases and updates itself with electron-updater. Caddy only fronts the API.
- PostgreSQL is backed up nightly with `pg_dump` to off-site storage.
- Exactly one server instance runs, which keeps the in-process scheduler safe.

## Build order

Each step ends with something usable. The risky parts (sync and recurrence) come early.

1. **Skeleton:** monorepo, Postgres schema and migrations, Fastify server, auth with a CLI user, deployment pipeline.
2. **Online CRUD:** one-off todos and categories through the API, with the week, workweek and day views and drag and drop.
3. **Offline sync:** local SQLite, the outbox, push and pull with the conflict rules, then the WebSocket notification. Test with the app on two machines, one offline.
4. **Rollover:** the nightly job with catch-up on startup, tested with a fake clock.
5. **Series:** the recurrence functions, window generation, the series editor and edit/delete propagation with `overridden_fields`.
6. **Polish:** backlog panel, category filter, keyboard shortcuts, light and dark themes, Windows installer and auto-update.
7. **Android:** an Expo day view on the shared core.
