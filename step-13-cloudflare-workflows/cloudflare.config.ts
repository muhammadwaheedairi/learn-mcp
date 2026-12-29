import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-13",
    compatibilityDate: "2026-12-28",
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
      GenerateSalesReportWorkflow: exports.workflow({
        name: "learn-mcp-step-13-sales-report",
      }),
    },
    triggers: [
      // Main queue consumer: processes import batches
      triggers.queue({
        name: "learn-mcp-step-13-order-imports",
        maxBatchSize: 50,
        maxBatchTimeout: 10,
        maxRetries: 3,
        deadLetterQueue: "learn-mcp-step-13-order-imports-dlq",
      }),
      // DLQ consumer: marks exhausted messages as failed
      triggers.queue({
        name: "learn-mcp-step-13-order-imports-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 1,
      }),
    ],
    env: {
      // Deployed Worker URL. .dev.vars overrides it with http://localhost:8787 locally.
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-13.waheedmcp1.workers.dev"),
      // Secret: signs session cookies and encrypts stored secrets. Never in git.
      // .dev.vars locally, cf workers secrets update BETTER_AUTH_SECRET in production.
      BETTER_AUTH_SECRET: bindings.secret(),
      // D1 for auth data only. Migrations: cf d1 migrations apply <id> --dir migrations
      DB: bindings.d1({
        name: "learn-mcp-step-13-auth",
        id: "23848ad4-f666-4a1f-a996-106ed11cf0c2", // Replace with actual ID after creating
      }),
      // Hyperdrive to Neon (shared tier), query caching disabled (a cache can't see app.tenant_id).
      HYPERDRIVE: bindings.hyperdrive({
        id: "468d00d6b0424108b5fc54baa18652c3", // Replace with actual ID after creating
      }),
      // Hyperdrive for enterprise tier tenants (dedicated databases).
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "d6059fde2dfd4c69acb3ae8db3ead275", // Replace with actual ID after creating
      }),
      // KV for caching per-company settings (tenantKey(ctx, "settings"))
      SETTINGS_CACHE: bindings.kv({
        id: "690942af229f497493247663d7dd17f0", // Replace with actual ID after creating
      }),
      // Workers AI for embeddings (bge-m3, 1,024 dimensions)
      AI: bindings.ai(),
      // Embeddings provider: "test" for deterministic test embedder, empty/undefined for Workers AI (default).
      // Set in vitest.config.ts for tests, empty in production.
      EMBEDDINGS_PROVIDER: bindings.text(""),
      // Durable Object for per-user state (drafts, rate limits)
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-13",
        exportName: "UserState",
      }),
      // Queue for bulk order imports (producer binding)
      ORDER_IMPORT_QUEUE: bindings.queue({
        name: "learn-mcp-step-13-order-imports",
      }),
      // Workflow for durable year-end sales reports
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "learn-mcp-step-13-sales-report",
        worker: "learn-mcp-step-13",
        exportName: "GenerateSalesReportWorkflow",
      }),
    },
  },
});
