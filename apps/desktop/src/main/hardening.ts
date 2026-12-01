// Electron hardening (docs/architecture.md > Auth, security and deployment > Hardening).
// Kept free of `electron` imports so it can be tested and reused by the Vite config.

/** BrowserWindow webPreferences: context isolation on, Node off, renderer sandboxed. */
export function webPreferences(preload: string) {
  return {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    spellcheck: true,
  } as const;
}

/**
 * The UI's Content Security Policy (set as a meta tag in index.html). The UI talks to
 * nothing but the main process over IPC, so it needs no network access. Development adds
 * Vite's injected styles and hot-reload socket.
 */
export function contentSecurityPolicy({ dev }: { dev: boolean }): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    dev ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    dev ? "connect-src ws://localhost:* http://localhost:*" : "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");
}

/** Navigation is only allowed within the loaded app (same page for file://, same origin for the dev server). */
export function isAllowedNavigation(appUrl: string, target: string): boolean {
  const app = new URL(appUrl);
  const to = new URL(target);
  if (app.protocol === "file:") return to.protocol === "file:" && to.pathname === app.pathname;
  return to.origin === app.origin;
}
