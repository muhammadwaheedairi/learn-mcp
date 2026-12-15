import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-08",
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
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-08.waheedmcp.workers.dev"),
      // Secret: signs session cookies and encrypts stored secrets. Never in git.
      // .dev.vars locally, cf workers secrets update BETTER_AUTH_SECRET in production.
      BETTER_AUTH_SECRET: bindings.secret(),
      // D1 for auth data only. Migrations: cf d1 migrations apply <id> --dir migrations
      DB: bindings.d1({
        name: "learn-mcp-step-08-auth",
        id: "02668499-866c-4027-81cd-7069f38253cc",
      }),
      // Hyperdrive to Neon (shared tier), query caching disabled (a cache can't see app.tenant_id).
      HYPERDRIVE: bindings.hyperdrive({
        id: "299f6c636725440dbc1f2ab0ed86c21c",
      }),
      // Hyperdrive for enterprise tier tenants (dedicated databases).
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "f9283bcb520e4d1d8e5d09654360cce7",
      }),
      // KV for caching per-company settings (tenantKey(ctx, "settings"))
      SETTINGS_CACHE: bindings.kv({
        id: "b137708afc8f4b88b37c296cc91b5647",
      }),
      // Workers AI for embeddings (bge-m3, 1,024 dimensions)
      AI: bindings.ai(),
      // Embeddings provider: "test" for deterministic test embedder, empty/undefined for Workers AI (default).
      // Set in vitest.config.ts for tests, empty in production.
      EMBEDDINGS_PROVIDER: bindings.text(""),
    },
  },
});
