import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-12",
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
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
    },
    triggers: [
      // Main queue consumer: processes import batches
      triggers.queue({
        name: "learn-mcp-step-12-order-imports",
        maxBatchSize: 50,
        maxBatchTimeout: 10,
        maxRetries: 3,
        deadLetterQueue: "learn-mcp-step-12-order-imports-dlq",
      }),
      // DLQ consumer: marks exhausted messages as failed
      triggers.queue({
        name: "learn-mcp-step-12-order-imports-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 1,
      }),
    ],
    env: {
      // Deployed Worker URL. .dev.vars overrides it with http://localhost:8787 locally.
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-12.waheedmcp1.workers.dev"),
      // Secret: signs session cookies and encrypts stored secrets. Never in git.
      // .dev.vars locally, cf workers secrets update BETTER_AUTH_SECRET in production.
      BETTER_AUTH_SECRET: bindings.secret(),
      // D1 for auth data only. Migrations: cf d1 migrations apply <id> --dir migrations
      DB: bindings.d1({
        name: "learn-mcp-step-12-auth",
        id: "769ee0e9-c657-4a69-84a8-bbd8816d0434",
      }),
      // Hyperdrive to Neon (shared tier), query caching disabled (a cache can't see app.tenant_id).
      HYPERDRIVE: bindings.hyperdrive({
        id: "f0e507da468c43328d1521df49c5f1a8",
      }),
      // Hyperdrive for enterprise tier tenants (dedicated databases).
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "aa2f6e974a304b0a87a7d7511f468540",
      }),
      // KV for caching per-company settings (tenantKey(ctx, "settings"))
      SETTINGS_CACHE: bindings.kv({
        id: "e439f90bd8cb4376b54dcbb6f2d6c5d5",
      }),
      // Workers AI for embeddings (bge-m3, 1,024 dimensions)
      AI: bindings.ai(),
      // Embeddings provider: "test" for deterministic test embedder, empty/undefined for Workers AI (default).
      // Set in vitest.config.ts for tests, empty in production.
      EMBEDDINGS_PROVIDER: bindings.text(""),
      // Durable Object for per-user state (drafts, rate limits)
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-12",
        exportName: "UserState",
      }),
      // Queue for bulk order imports (producer binding)
      ORDER_IMPORT_QUEUE: bindings.queue({
        name: "learn-mcp-step-12-order-imports",
      }),
    },
  },
});
