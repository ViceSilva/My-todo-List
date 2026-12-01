# 08 Desktop shell: Electron, local SQLite, sign-in

Status: ready-for-agent
Blocked by: 07

`apps/desktop`: Electron + React + Vite. better-sqlite3 storage adapter in the main process (implements the core interface), narrow IPC API via preload, change events to the UI. Sign-in screen (server URL, email, password); token stored with safeStorage. Hardening: contextIsolation, nodeIntegration off, strict CSP. Sync engine wired up. See `docs/architecture.md` › Clients, Auth.
