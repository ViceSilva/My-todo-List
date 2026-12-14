import { defineConfig } from "electron-vite";
import { contentSecurityPolicy } from "./src/main/hardening.ts";

// electron-vite builds three bundles: main (Node, ESM), preload (sandboxed, so CommonJS) and
// the renderer (React). @todo/core ships TypeScript source, so it is bundled, not externalized.
// Release builds sign in to this server; point a dev build elsewhere with TODO_SERVER_URL.
const serverUrl = process.env.TODO_SERVER_URL ?? "https://vice.rat00lis.com";

export default defineConfig({
  main: {
    define: { __SERVER_URL__: JSON.stringify(serverUrl) },
    build: { externalizeDeps: { exclude: ["@todo/core"] } },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: ["@todo/core"] },
      rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } },
    },
  },
  renderer: {
    esbuild: { jsx: "automatic" },
    plugins: [
      {
        name: "csp",
        transformIndexHtml: (html, ctx) =>
          html.replace("%CSP%", contentSecurityPolicy({ dev: Boolean(ctx.server) })),
      },
    ],
  },
});
