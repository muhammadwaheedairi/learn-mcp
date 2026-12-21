// Admin helper for registering SSO providers using Better Auth's real SSO API.
// This demonstrates how to link an OIDC provider to an organization.
// In production, this would be called from an admin dashboard, not exposed publicly.

import { auth } from "./auth";

interface RegisterSSOProviderRequest {
  providerId: string;
  issuer: string;
  domain: string;
  organizationId: string;
  oidcConfig: {
    clientId: string;
    clientSecret: string;
    scope?: string[];
  };
}

/**
 * Registers an SSO provider for an organization using Better Auth's API.
 *
 * Example: Register Okta for Acme Corp
 *
 * await registerSSOProvider({
 *   providerId: "acme-okta",
 *   issuer: "https://dev-123456.okta.com",
 *   domain: "acme.com",
 *   organizationId: "org_acme",
 *   oidcConfig: {
 *     clientId: "0oa...",
 *     clientSecret: "secret...",
 *     scope: ["openid", "profile", "email"]
 *   }
 * }, request.headers);
 *
 * Security notes:
 * - Only call this from admin-authenticated routes
 * - Never hardcode real IdP credentials
 * - Verify organizationId matches the caller's organization
 * - clientSecret is encrypted by Better Auth before storage
 */
export async function registerSSOProvider(
  body: RegisterSSOProviderRequest,
  headers: Headers
): Promise<{ success: boolean; signInUrl?: string; error?: string }> {
  try {
    // Better Auth's real SSO API creates the ssoProvider record
    const result = await auth.api.registerSSOProvider({
      body: {
        providerId: body.providerId,
        type: "oidc",
        issuer: body.issuer,
        domain: body.domain,
        organizationId: body.organizationId,
        oidcConfig: body.oidcConfig,
      },
      headers,
    });

    // After registration, users from body.domain can sign in at this URL
    const signInUrl = `${auth.options.baseURL}/api/auth/sso/sign-in/${body.providerId}`;

    return {
      success: true,
      signInUrl,
    };
  } catch (error) {
    console.error("registerSSOProvider failed", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Example admin route handler (not exposed publicly in this step).
 *
 * In a real implementation, this would:
 * 1. Verify the caller is an admin of organizationId
 * 2. Validate the providerId is unique
 * 3. Never accept clientSecret from tool input (fetch from secure vault)
 * 4. Return only non-sensitive fields
 */
export async function handleRegisterSSO(request: Request): Promise<Response> {
  // Parse request body
  let body: RegisterSSOProviderRequest;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Validate required fields
  if (!body.providerId || !body.issuer || !body.domain || !body.organizationId) {
    return Response.json(
      { error: "Missing required fields: providerId, issuer, domain, organizationId" },
      { status: 400 }
    );
  }

  if (!body.oidcConfig?.clientId || !body.oidcConfig?.clientSecret) {
    return Response.json(
      { error: "Missing OIDC config: clientId and clientSecret required" },
      { status: 400 }
    );
  }

  // TODO: Verify caller is admin of body.organizationId
  // For now, this route is not exposed in the Worker's routing

  const result = await registerSSOProvider(body, request.headers);

  if (!result.success) {
    return Response.json({ error: result.error }, { status: 500 });
  }

  return Response.json({
    success: true,
    providerId: body.providerId,
    signInUrl: result.signInUrl,
    message: `SSO provider registered. Users with @${body.domain} emails can sign in at ${result.signInUrl}`,
  });
}
