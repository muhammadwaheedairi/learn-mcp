// Who is calling /mcp: turns a verified access token into the user, company,
// role and tier the tools act for. Tools never take these as arguments.
import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { ORG_CLAIM } from "./options";
import type { Tier } from "./tenant";

export type Role = "admin" | "member";

export interface Caller {
  userId: string;
  orgId: string;
  role: Role;
  tier: Tier;
  hyperdriveBindingName?: string;  // For enterprise tier: which Hyperdrive binding to use
}

// The verified JWT payload, as far as we use it.
export interface AccessTokenClaims {
  sub?: string;
  azp?: string;
  scope?: string;
  exp?: number;
  [ORG_CLAIM]?: unknown;
}

// User and company come from the token (our server signed it, so they can't
// be forged). The role, tier, and hyperdriveBindingName do NOT: role is read
// from the member table, and tier/hyperdriveBindingName are read from the
// tenants table, all on every request, so removing or demoting someone, or
// changing a company's tier, takes effect on their next call, not when their
// token expires. Returns null when they are no longer a member or the company
// doesn't exist in the tenants table.
export async function resolveCaller(claims: AccessTokenClaims): Promise<Caller | null> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (!userId || typeof orgId !== "string") return null;

  // Check membership and get current role
  const memberRow = await env.DB.prepare(
    `SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`,
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!memberRow) return null;

  // Get the company's tier and Hyperdrive binding name
  const tenantRow = await env.DB.prepare(
    `SELECT "tier", "hyperdrive_binding_name" FROM "tenants" WHERE "org_id" = ?`,
  )
    .bind(orgId)
    .first<{ tier: string; hyperdrive_binding_name: string | null }>();

  // If the company isn't in the tenants table, default to shared tier
  const tier: Tier = tenantRow?.tier === "enterprise" ? "enterprise" : "shared";
  const hyperdriveBindingName = tenantRow?.hyperdrive_binding_name || undefined;

  // Better Auth stores roles as text (a member can even hold several,
  // comma-separated). Anything other than admin counts as a plain member.
  const role: Role = memberRow.role.split(",").includes("admin") ? "admin" : "member";
  return { userId, orgId, role, tier, hyperdriveBindingName };
}

// The MCP SDK passes AuthInfo through to every handler as ctx.http.authInfo
// (and to the server factory); we carry the caller in its `extra` field.
export function toAuthInfo(token: string, claims: AccessTokenClaims, caller: Caller): AuthInfo {
  return {
    token,
    clientId: claims.azp ?? "unknown",
    scopes: claims.scope?.split(" ") ?? [],
    expiresAt: claims.exp,
    extra: { caller },
  };
}

export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  // Unreachable through /mcp (the auth check runs first); a loud failure is
  // safer than a tool running with no identity.
  if (!caller) throw new Error("No authenticated caller on this request.");
  return caller;
}

// Reads about the caller's company. Every query takes the company ID from
// the verified caller, never from tool input.

export interface CompanyMember {
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

// At most this many members in one answer, so a big company can't flood the
// model's context. Paging can come when a company is that big (step 07).
export const MEMBER_LIST_LIMIT = 100;

export async function listCompanyMembers(orgId: string): Promise<CompanyMember[]> {
  const { results } = await env.DB.prepare(
    `SELECT u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
       FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ?
      ORDER BY m."createdAt"
      LIMIT ?`,
  )
    .bind(orgId, MEMBER_LIST_LIMIT)
    .all<CompanyMember>();
  return results;
}
