import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, isAllowedNavigation, webPreferences } from "./hardening.ts";

describe("Electron hardening (docs/architecture.md > Hardening)", () => {
  it("isolates the UI from Node", () => {
    expect(webPreferences("/app/preload.cjs")).toMatchObject({
      preload: "/app/preload.cjs",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    });
  });

  it("ships a strict CSP: own scripts only, no remote connections from the UI", () => {
    const csp = contentSecurityPolicy({ dev: false });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline'[^;]*script|\*/);
  });

  it("lets only the dev server's hot reload socket through in development", () => {
    expect(contentSecurityPolicy({ dev: true })).toContain("connect-src ws://localhost:*");
  });

  it("allows navigation only within the app", () => {
    expect(isAllowedNavigation("file:///C:/app/out/renderer/index.html", "file:///C:/app/out/renderer/index.html")).toBe(true);
    expect(isAllowedNavigation("http://localhost:5173/", "http://localhost:5173/#x")).toBe(true);
    expect(isAllowedNavigation("http://localhost:5173/", "https://evil.example/")).toBe(false);
  });

});
