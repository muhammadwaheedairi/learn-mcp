import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-07",
    compatibilityDate: "2026-08-22",
    entrypoint: "src/index.ts",
    workersDev: true,
    previewUrls: false,
    observability: {
      enabled: true,
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/mcp", "/api/*", "/.well-known/*"],
    },
    env: {
      // Deployed Worker URL. .dev.vars overrides it with http://localhost:8787 locally.
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-07.waheedmcp.workers.dev"),
      // Secret: signs session cookies and encrypts stored secrets. Never in git.
      // .dev.vars locally, cf workers secrets update BETTER_AUTH_SECRET in production.
      BETTER_AUTH_SECRET: bindings.secret(),
      // D1 for auth data only. Migrations: cf d1 migrations apply <id> --dir migrations
      DB: bindings.d1({
        name: "learn-mcp-step-07-auth",
        id: "PLACEHOLDER_YOU_WILL_CREATE_THIS",
      }),
      // Hyperdrive to Neon, query caching disabled (a cache can't see app.tenant_id).
      HYPERDRIVE: bindings.hyperdrive({
        id: "PLACEHOLDER_YOU_WILL_CREATE_THIS",
      }),
    },
  },
});
