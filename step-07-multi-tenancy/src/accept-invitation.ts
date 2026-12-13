// API endpoint: accept a company invitation for a signed-in user whose verified
// email matches the invitation. All the multi-tenancy constraints from TENANCY.md
// apply: email must be verified, must match exactly, invitation must be pending
// and not expired.

import { env } from "cloudflare:workers";
import { auth } from "./auth";
import { safeError } from "./safe-error";

interface AcceptInvitationRequest {
  invitationId: string;
}

export async function handleAcceptInvitation(
  request: Request,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  try {
    // 1. Require a signed-in browser session
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) {
      return Response.json(
        { error: "Not signed in. Please sign in first." },
        { status: 401 },
      );
    }

    const { user } = session;

    // 2. Require verified email
    if (!user.emailVerified) {
      return Response.json(
        {
          error:
            "Email not verified (403). Your email address must be verified before accepting invitations. Check your inbox for a verification email.",
        },
        { status: 403 },
      );
    }

    // Parse request body
    const body = (await request.json()) as AcceptInvitationRequest;
    const { invitationId } = body;

    if (!invitationId || typeof invitationId !== "string") {
      return Response.json(
        { error: "Missing or invalid invitation ID" },
        { status: 400 },
      );
    }

    // Fetch the invitation
    const invitation = await env.DB.prepare(
      `SELECT "id", "email", "organizationId", "role", "status", "expiresAt"
       FROM "invitation"
       WHERE "id" = ?`,
    )
      .bind(invitationId)
      .first<{
        id: string;
        email: string;
        organizationId: string;
        role: string;
        status: string;
        expiresAt: string;
      }>();

    if (!invitation) {
      return Response.json(
        {
          error:
            "Invitation not found. It may have been deleted or the link is incorrect.",
        },
        { status: 404 },
      );
    }

    // 3. Require exact case-consistent email match
    if (user.email !== invitation.email) {
      return Response.json(
        {
          error: `Email mismatch (403). This invitation is for ${invitation.email}, but you are signed in as ${user.email}. Sign in with the invited email address.`,
        },
        { status: 403 },
      );
    }

    // 4. Check invitation is pending and not expired
    if (invitation.status !== "pending") {
      return Response.json(
        {
          error: `Invitation already ${invitation.status}. This invitation has already been processed.`,
        },
        { status: 400 },
      );
    }

    const expiresAt = new Date(invitation.expiresAt);
    if (expiresAt < new Date()) {
      return Response.json(
        {
          error: "Invitation expired. Ask the admin to send a new invitation.",
        },
        { status: 400 },
      );
    }

    // Check if already a member (avoid duplicates)
    const existingMember = await env.DB.prepare(
      `SELECT "userId" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`,
    )
      .bind(user.id, invitation.organizationId)
      .first();

    if (existingMember) {
      // Mark invitation as accepted anyway (idempotent)
      await env.DB.prepare(
        `UPDATE "invitation" SET "status" = ? WHERE "id" = ?`,
      )
        .bind("accepted", invitationId)
        .run();

      // Get company name
      const org = await env.DB.prepare(
        `SELECT "name" FROM "organization" WHERE "id" = ?`,
      )
        .bind(invitation.organizationId)
        .first<{ name: string }>();

      return Response.json({
        message: "You are already a member of this company.",
        companyName: org?.name || "the company",
      });
    }

    // Create the member row
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO "member" ("id", "userId", "organizationId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        user.id,
        invitation.organizationId,
        invitation.role ?? "member",
        now,
      )
      .run();

    // Mark invitation as accepted
    await env.DB.prepare(`UPDATE "invitation" SET "status" = ? WHERE "id" = ?`)
      .bind("accepted", invitationId)
      .run();

    // Get company name for the success message
    const org = await env.DB.prepare(
      `SELECT "name" FROM "organization" WHERE "id" = ?`,
    )
      .bind(invitation.organizationId)
      .first<{ name: string }>();

    return Response.json({
      message: `Successfully joined ${org?.name || "the company"} as ${invitation.role}.`,
      companyName: org?.name || "the company",
      role: invitation.role,
    });
  } catch (error) {
    console.error("Accept invitation failed", safeError(error));
    return Response.json(
      { error: "Failed to accept invitation. Please try again." },
      { status: 500 },
    );
  }
}
