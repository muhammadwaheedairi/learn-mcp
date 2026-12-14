# Step 08 Setup Guide

Step 07 has been copied to step-08-semantic-search-pgvector and prepared as a new step.

## ✅ What's been done

- [x] Copied all source, config and test files from step-07
- [x] Updated Worker name to `learn-mcp-step-08`
- [x] Updated package.json name and description
- [x] Set compatibilityDate to `2025-01-28`
- [x] Updated server name in src/index.ts
- [x] Updated test comments to reference step-08
- [x] Installed dependencies (npm install succeeded)
- [x] Typecheck passes
- [x] Prepared Hyperdrive template (hyperdrive.json.example)

## 🚧 What YOU need to do

### 1. Create D1 database for auth

```bash
npx cf d1 create learn-mcp-step-08-auth
```

Copy the `database_id` from the output and update `cloudflare.config.ts`:

```typescript
DB: bindings.d1({
  name: "learn-mcp-step-08-auth",
  id: "REPLACE_WITH_YOUR_D1_DATABASE_ID",  // ← paste here
}),
```

Then apply migrations:

```bash
npx cf d1 migrations apply learn-mcp-step-08-auth --local --dir migrations
npx cf d1 migrations apply <database-id> --dir migrations
```

### 2. Create Neon branch for step-08

In Neon console or CLI, create a new branch `step-08` from `step-07`:

```bash
# If using Neon CLI:
neonctl branches create --name step-08 --parent step-07
```

Apply any new Neon migrations to this branch (if step-08 adds new ones).

### 3. Create KV namespace for settings cache

```bash
npx cf kv namespace create SETTINGS_CACHE
```

Update `cloudflare.config.ts` with the returned ID:

```typescript
SETTINGS_CACHE: bindings.kv({
  id: "REPLACE_WITH_YOUR_KV_ID",  // ← paste here
}),
```

### 4. Create Hyperdrive configs

I've created `hyperdrive.json.example` with the config structure. You need to run:

```bash
# For shared tier (replace with your step-08 branch connection string):
npx cf hyperdrive create learn-mcp-step-08-neon \
  --connection-string="postgresql://stockroom_connector:PASSWORD@ep-xxx.neon.tech/neondb?sslmode=require" \
  --caching-disabled

# For enterprise tier:
npx cf hyperdrive create learn-mcp-step-08-neon-enterprise \
  --connection-string="postgresql://stockroom_connector:PASSWORD@ep-xxx-enterprise.neon.tech/neondb?sslmode=require" \
  --caching-disabled
```

Update `cloudflare.config.ts` with both IDs:

```typescript
HYPERDRIVE: bindings.hyperdrive({
  id: "REPLACE_WITH_YOUR_HYPERDRIVE_ID",  // ← shared tier
}),
HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
  id: "REPLACE_WITH_YOUR_ENTERPRISE_HYPERDRIVE_ID",  // ← enterprise tier
}),
```

### 5. Generate and set BETTER_AUTH_SECRET

```bash
# Generate a new secret:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

# Set it for deployed Worker (paste value at prompt):
npx cf workers secrets update BETTER_AUTH_SECRET --name learn-mcp-step-08
```

### 6. Create .dev.vars from .dev.vars.example

```bash
cp .dev.vars.example .dev.vars
```

Then edit `.dev.vars` and fill in:
- `BETTER_AUTH_SECRET` (from step 5)
- `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` (step-08 branch connector URL)
- `DATABASE_URL` (step-08 branch owner URL)
- `DATABASE_URL_TEST` (step-08-test branch owner URL)
- `DATABASE_URL_TEST_CONNECTOR` (step-08-test branch connector URL)
- Enterprise test URLs (if you have an enterprise test database)

### 7. Verify everything works

```bash
npm run typecheck  # ✅ already passes
npm run dev        # start local server
npm test           # run tests (after creating test branch and setting URLs)
```

### 8. When ready, deploy

```bash
npm run deploy
```

This will deploy as `learn-mcp-step-08.waheedmcp.workers.dev` (separate from step-07).

---

## 📋 Checklist

- [ ] D1 database created and ID in cloudflare.config.ts
- [ ] D1 migrations applied (local and remote)
- [ ] Neon branch `step-08` created from `step-07`
- [ ] KV namespace created and ID in cloudflare.config.ts
- [ ] Hyperdrive configs created (shared and enterprise) and IDs in cloudflare.config.ts
- [ ] BETTER_AUTH_SECRET generated and set
- [ ] .dev.vars created with all connection strings
- [ ] `npm run dev` works
- [ ] Tests pass
- [ ] Deployed successfully

---

**Next:** Once setup is complete, you're ready to start building step 08's semantic search features!
