// Tenant router: resolves which database connection to use based on tenant tier.
// Shared-tier companies use the shared Hyperdrive config with RLS.
// Enterprise-tier companies use their own dedicated Hyperdrive config.
//
// Tools never know which tier they're using - they just call forTenant() and
// the router decides which database connection to use behind the scenes.

import { env } from "cloudflare:workers";
import type { DatabaseContext } from "./db";

// Returns the connection string for the tenant's database.
// Shared tier: uses the shared HYPERDRIVE binding.
// Enterprise tier: uses a dedicated Hyperdrive binding named in DatabaseContext.
export function getConnectionForTenant(ctx: DatabaseContext): string {
  if (ctx.tier === "shared") {
    // Shared tier: all shared tenants use the same Hyperdrive config
    // In production, env.HYPERDRIVE is an object with .connectionString
    // In tests (Miniflare), it's the connection string directly
    const hyperdrive = env.HYPERDRIVE as any;
    return typeof hyperdrive === "string" ? hyperdrive : hyperdrive.connectionString;
  }

  // Enterprise tier: use the Hyperdrive binding specified in hyperdriveBindingName
  if (!ctx.hyperdriveBindingName) {
    throw new Error(
      `Enterprise tenant ${ctx.orgId} has no hyperdriveBindingName. ` +
      `This should have been set by resolveCaller().`
    );
  }

  // The Worker must have a Hyperdrive binding with this name in cloudflare.config.ts
  const binding = (env as any)[ctx.hyperdriveBindingName];
  if (!binding) {
    throw new Error(
      `Hyperdrive binding "${ctx.hyperdriveBindingName}" not found in Worker env. ` +
      `Add it to cloudflare.config.ts with bindings.hyperdrive().`
    );
  }

  // In production, binding is an object with .connectionString
  // In tests (Miniflare), it's the connection string directly
  return typeof binding === "string" ? binding : binding.connectionString;
}
