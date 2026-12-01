import { defineConfig } from "electron-vite";
import { contentSecurityPolicy } from "./src/main/hardening.ts";

// electron-vite builds three bundles: main (Node, ESM), preload (sandboxed, so CommonJS) and
// the renderer (React). @todo/core ships TypeScript source, so it is bundled, not externalized.
export default defineConfig({
  main: {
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
