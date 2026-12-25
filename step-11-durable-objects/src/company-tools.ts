// Company management tools: list companies, settings, member invitations and removal.
// All follow the multi-tenancy rules in TENANCY.md.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import type { Caller } from "./identity";
import { tenantKey } from "./tenant";
import { safeError } from "./safe-error";
import { enforceWriteRateLimit } from "./user-state";

const closedWorld = { openWorldHint: false } as const;

// Company settings stored in Neon with RLS, cached in KV
interface CompanySettings {
  currency: string;
  fiscalYearStart: number;
  salesThreshold: string;
  updatedAt: string;
  updatedBy: string;
}

// Reads settings from cache first, falls back to database
export async function getSettings(caller: Caller): Promise<CompanySettings | null> {
  const cacheKey = tenantKey(caller, "settings");

  // Try cache first
  const cached = await env.SETTINGS_CACHE.get(cacheKey, "json");
  if (cached) {
    return cached as CompanySettings;
  }

  // Fall back to database
  const settings = await forTenant(caller, async (client) => {
    const result = await client.query(
      `SELECT currency, fiscal_year_start, sales_threshold, updated_at, updated_by
       FROM public.company_settings
       WHERE org_id = $1`,
      [caller.orgId],
    );

    if (result.rows.length === 0) {
      return null;
    }

    const row = result.rows[0];
    return {
      currency: row.currency,
      fiscalYearStart: row.fiscal_year_start,
      salesThreshold: row.sales_threshold,
      updatedAt: new Date(row.updated_at).toISOString(),
      updatedBy: row.updated_by,
    };
  });

  // Cache for 5 minutes
  if (settings) {
    await env.SETTINGS_CACHE.put(cacheKey, JSON.stringify(settings), {
      expirationTtl: 300,
    });
  }

  return settings;
}

export function registerCompanyTools(server: McpServer, caller: Caller): void {
  // Lists all companies the authenticated user belongs to
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "Lists all companies (organizations) the authenticated user belongs to, with their role in each. " +
        "To work in a different company, the user must disconnect and reconnect in Claude or ChatGPT, " +
        "then pick the new company during the OAuth flow. No tool can change which company a token represents.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        companies: z.array(
          z.object({
            id: z.string().describe("The company's unique identifier."),
            name: z.string().describe("The company's name."),
            role: z
              .string()
              .describe("The user's role in this company: admin or member."),
            current: z
              .boolean()
              .describe(
                "True if this is the company the user is currently connected to.",
              ),
          }),
        ),
        message: z
          .string()
          .describe("Instructions on how to switch companies."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        ...closedWorld,
      },
    },
    async () => {
      try {
        const { results } = await env.DB.prepare(
          `SELECT m."organizationId", o."name", m."role"
           FROM "member" m
           JOIN "organization" o ON o."id" = m."organizationId"
           WHERE m."userId" = ?
           ORDER BY m."createdAt"`,
        )
          .bind(caller.userId)
          .all<{ organizationId: string; name: string; role: string }>();

        const companies = results.map((r) => ({
          id: r.organizationId,
          name: r.name,
          role: r.role.includes("admin") ? "admin" : "member",
          current: r.organizationId === caller.orgId,
        }));

        const message =
          "To work in a different company, disconnect and reconnect in your MCP client " +
          "(Claude or ChatGPT), then pick the company you want during sign-in.";

        return {
          content: [
            {
              type: "text",
              text:
                `You belong to ${companies.length} ${companies.length === 1 ? "company" : "companies"}:\n` +
                companies
                  .map(
                    (c) =>
                      `- ${c.name} (${c.role})${c.current ? " ← current" : ""}`,
                  )
                  .join("\n") +
                `\n\n${message}`,
            },
          ],
          structuredContent: { companies, message },
        };
      } catch (error) {
        console.error("list_my_companies failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Failed to list companies. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    },
  );

  // Reads the current company's settings
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Retrieves the authenticated user's company settings: currency (3-letter code), " +
        "fiscal year start month (1-12), and sales threshold for alerts.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        currency: z.string().describe("Currency code (e.g., USD, EUR, GBP)."),
        fiscalYearStart: z
          .number()
          .describe("Fiscal year start month (1 = January, 12 = December)."),
        salesThreshold: z
          .string()
          .describe("Sales threshold for alerts, as a decimal string."),
        updatedAt: z
          .string()
          .describe("When settings were last changed, ISO 8601 UTC."),
        updatedBy: z
          .string()
          .describe("User ID of the admin who last updated settings."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        ...closedWorld,
      },
    },
    async () => {
      try {
        const settings = await getSettings(caller);

        if (!settings) {
          // No settings row yet - return defaults
          const defaults = {
            currency: "USD",
            fiscalYearStart: 1,
            salesThreshold: "0.00",
            updatedAt: new Date().toISOString(),
            updatedBy: "system",
          };
          return {
            content: [
              {
                type: "text",
                text:
                  `Company settings (defaults):\n` +
                  `Currency: ${defaults.currency}\n` +
                  `Fiscal year starts: Month ${defaults.fiscalYearStart}\n` +
                  `Sales alert threshold: ${defaults.salesThreshold}`,
              },
            ],
            structuredContent: defaults,
          };
        }

        return {
          content: [
            {
              type: "text",
              text:
                `Company settings:\n` +
                `Currency: ${settings.currency}\n` +
                `Fiscal year starts: Month ${settings.fiscalYearStart}\n` +
                `Sales alert threshold: ${settings.salesThreshold}\n` +
                `Last updated: ${settings.updatedAt}`,
            },
          ],
          structuredContent: settings,
        };
      } catch (error) {
        console.error("get_company_settings failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Failed to retrieve company settings. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    },
  );

  // Admin only: updates company settings
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Updates the company's configuration. Only admins can use this tool. " +
        "All fields are optional; omit a field to keep its current value.",
      inputSchema: z
        .object({
          currency: z
            .string()
            .length(3)
            .optional()
            .describe("3-letter currency code (e.g., USD, EUR, GBP)."),
          fiscalYearStart: z
            .number()
            .int()
            .min(1)
            .max(12)
            .optional()
            .describe("Fiscal year start month (1-12)."),
          salesThreshold: z
            .string()
            .regex(/^\d+(\.\d{1,2})?$/)
            .optional()
            .describe("Sales threshold as decimal string."),
        })
        .strict(),
      outputSchema: z.object({
        updated: z.boolean().describe("True if settings were updated."),
        settings: z.object({
          currency: z.string(),
          fiscalYearStart: z.number(),
          salesThreshold: z.string(),
        }),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        ...closedWorld,
      },
    },
    async (input) => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      if (caller.role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can update settings. Your role is member.",
            },
          ],
          isError: true,
        };
      }

      try {
        // Get current settings or use defaults
        const current = await getSettings(caller);
        const currency = input.currency ?? current?.currency ?? "USD";
        const fiscalYearStart =
          input.fiscalYearStart ?? current?.fiscalYearStart ?? 1;
        const salesThreshold =
          input.salesThreshold ?? current?.salesThreshold ?? "0.00";

        await forTenant(
          caller,
          async (client) => {
            await client.query(
              `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_by)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (org_id) DO UPDATE
             SET currency = EXCLUDED.currency,
                 fiscal_year_start = EXCLUDED.fiscal_year_start,
                 sales_threshold = EXCLUDED.sales_threshold,
                 updated_at = now(),
                 updated_by = EXCLUDED.updated_by`,
              [
                caller.orgId,
                currency,
                fiscalYearStart,
                salesThreshold,
                caller.userId,
              ],
            );
          },
          { write: true },
        );

        // Clear the cache so next read gets fresh data
        const cacheKey = tenantKey(caller, "settings");
        await env.SETTINGS_CACHE.delete(cacheKey);

        return {
          content: [
            {
              type: "text",
              text:
                `Settings updated:\n` +
                `Currency: ${currency}\n` +
                `Fiscal year starts: Month ${fiscalYearStart}\n` +
                `Sales alert threshold: ${salesThreshold}`,
            },
          ],
          structuredContent: {
            updated: true,
            settings: { currency, fiscalYearStart, salesThreshold },
          },
        };
      } catch (error) {
        console.error("update_company_settings failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Failed to update settings. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    },
  );

  // Admin only: invite a member to the company
  server.registerTool(
    "invite_member",
    {
      title: "Invite member",
      description:
        "Invites a person to join the company by email. Only admins can use this tool. " +
        "The server does not send email, so the invitee must accept by visiting the server while signed in " +
        "with a verified email that matches the invitation. The role defaults to 'member'.",
      inputSchema: z
        .object({
          email: z
            .string()
            .email()
            .describe("Email address of the person to invite."),
          role: z
            .enum(["admin", "member"])
            .default("member")
            .describe("Role to grant: admin or member."),
        })
        .strict(),
      outputSchema: z.object({
        invited: z.boolean().describe("True if invitation was created."),
        email: z.string().describe("Email address invited."),
        role: z.string().describe("Role they will have when they accept."),
        invitationId: z.string().describe("Unique invitation ID."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        ...closedWorld,
      },
    },
    async (input) => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      if (caller.role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can invite members. Your role is member.",
            },
          ],
          isError: true,
        };
      }

      try {
        // Check if already a member
        const existing = await env.DB.prepare(
          `SELECT u."id" FROM "user" u
           JOIN "member" m ON m."userId" = u."id"
           WHERE u."email" = ? AND m."organizationId" = ?`,
        )
          .bind(input.email, caller.orgId)
          .first();

        if (existing) {
          return {
            content: [
              {
                type: "text",
                text: `${input.email} is already a member of this company.`,
              },
            ],
            isError: true,
          };
        }

        // Create invitation using Better Auth's database schema
        // Better Auth stores invitations in the "invitation" table
        const invitationId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

        const now = new Date();
        await env.DB.prepare(
          `INSERT INTO "invitation" ("id", "email", "organizationId", "role", "inviterId", "expiresAt", "status", "createdAt")
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            invitationId,
            input.email,
            caller.orgId,
            input.role,
            caller.userId,
            expiresAt.toISOString(),
            "pending",
            now.toISOString(),
          )
          .run();

        return {
          content: [
            {
              type: "text",
              text:
                `Invited ${input.email} as ${input.role}. ` +
                `They must sign in to the server with a verified email matching ${input.email} to accept. ` +
                `The invitation expires in 7 days.`,
            },
          ],
          structuredContent: {
            invited: true,
            email: input.email,
            role: input.role,
            invitationId,
          },
        };
      } catch (error) {
        console.error("invite_member failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Failed to create invitation. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    },
  );

  // Admin only: remove a member from the company
  server.registerTool(
    "remove_member",
    {
      title: "Remove member",
      description:
        "Removes a person from the company by their email address. Only admins can use this tool. " +
        "The removed member loses access immediately on their next API call, not after their token expires.",
      inputSchema: z
        .object({
          email: z
            .string()
            .email()
            .describe("Email address of the member to remove."),
        })
        .strict(),
      outputSchema: z.object({
        removed: z.boolean().describe("True if member was removed."),
        email: z.string().describe("Email address removed."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        ...closedWorld,
      },
    },
    async (input) => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      if (caller.role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can remove members. Your role is member.",
            },
          ],
          isError: true,
        };
      }

      try {
        // Find the user by email
        const user = await env.DB.prepare(
          `SELECT "id" FROM "user" WHERE "email" = ?`,
        )
          .bind(input.email)
          .first<{ id: string }>();

        if (!user) {
          return {
            content: [
              {
                type: "text",
                text: `No user found with email ${input.email}.`,
              },
            ],
            isError: true,
          };
        }

        // Check if they're a member of this company
        const member = await env.DB.prepare(
          `SELECT "userId" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`,
        )
          .bind(user.id, caller.orgId)
          .first();

        if (!member) {
          return {
            content: [
              {
                type: "text",
                text: `${input.email} is not a member of this company.`,
              },
            ],
            isError: true,
          };
        }

        // Don't allow removing yourself
        if (user.id === caller.userId) {
          return {
            content: [
              {
                type: "text",
                text: "You cannot remove yourself from the company. Ask another admin to remove you.",
              },
            ],
            isError: true,
          };
        }

        // Remove the member
        await env.DB.prepare(
          `DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`,
        )
          .bind(user.id, caller.orgId)
          .run();

        return {
          content: [
            {
              type: "text",
              text: `Removed ${input.email} from the company. They will lose access on their next API call.`,
            },
          ],
          structuredContent: {
            removed: true,
            email: input.email,
          },
        };
      } catch (error) {
        console.error("remove_member failed", safeError(error));
        return {
          content: [
            {
              type: "text",
              text: "Failed to remove member. Try again in a moment.",
            },
          ],
          isError: true,
        };
      }
    },
  );
}
