import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-09",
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
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-09.waheedmcp.workers.dev"),
      // Secret: signs session cookies and encrypts stored secrets. Never in git.
      // .dev.vars locally, cf workers secrets update BETTER_AUTH_SECRET in production.
      BETTER_AUTH_SECRET: bindings.secret(),
      // D1 for auth data only. Migrations: cf d1 migrations apply <id> --dir migrations
      DB: bindings.d1({
        name: "learn-mcp-step-09-auth",
        id: "076e51e2-496d-4f90-a1db-58b746e50f20",
      }),
      // Hyperdrive to Neon (shared tier), query caching disabled (a cache can't see app.tenant_id).
      HYPERDRIVE: bindings.hyperdrive({
        id: "7b61e527435a4f139b99d5e6151fa34e",
      }),
      // Hyperdrive for enterprise tier tenants (dedicated databases).
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "e2296f1259484f8a9f55d9a74f93234a",
      }),
      // KV for caching per-company settings (tenantKey(ctx, "settings"))
      SETTINGS_CACHE: bindings.kv({
        id: "2a3cb0d3ecbc4434bf47234264904fa8",
      }),
      // Workers AI for embeddings (bge-m3, 1,024 dimensions)
      AI: bindings.ai(),
      // Embeddings provider: "test" for deterministic test embedder, empty/undefined for Workers AI (default).
      // Set in vitest.config.ts for tests, empty in production.
      EMBEDDINGS_PROVIDER: bindings.text(""),
    },
  },
});
