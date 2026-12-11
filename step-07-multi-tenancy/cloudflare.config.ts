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
        id: "14a01262-6ce2-40ae-98a1-5fac56785415",
      }),
      // Hyperdrive to Neon (shared tier), query caching disabled (a cache can't see app.tenant_id).
      HYPERDRIVE: bindings.hyperdrive({
        id: "5f429bb5107743d099b036f7a6506e41",
      }),
      // Hyperdrive for enterprise tier tenants (dedicated databases).
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "e28b80a8512d4b318708fc5209f4b7cc",
      }),
      // KV for caching per-company settings (tenantKey(ctx, "settings"))
      SETTINGS_CACHE: bindings.kv({
        id: "ce1df36241d044e1b3aa6d63ec45e4cc",
      }),
    },
  },
});
