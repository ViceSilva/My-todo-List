# 07 Client sync engine in core

Status: ready-for-agent
Blocked by: 04

`packages/core`: storage interface, outbox, local write actions (createTodo, editTodo, moveTodo, toggleDone, deleteTodo, category CRUD, series create/edit/delete), push, pull with cursor, rebase (re-apply pending ops over pulled rows), WebSocket client with reconnect, catch-up triggers. Test against an in-memory storage adapter and, where Postgres is available, a real server (two clients, one offline). See `docs/architecture.md` › Sync protocol, Clients.
