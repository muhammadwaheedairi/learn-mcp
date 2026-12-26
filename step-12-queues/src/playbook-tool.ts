import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { env } from "cloudflare:workers";
import type { Caller } from "./identity";
import { forTenant } from "./db";
import { safeError } from "./safe-error";
import { enforceWriteRateLimit } from "./user-state";

const closedWorld = { openWorldHint: false } as const;

// Tight length limits for playbook settings
const MAX_PRODUCT_TERMS = 10;
const MAX_TERM_LENGTH = 50;
const MAX_DEFINITION_LENGTH = 200;
const MAX_SIGNOFF_STEPS = 10;
const MAX_STEP_LENGTH = 100;

// Single-line plain characters allowlist (Unicode-aware)
// Allows letters, marks, numbers, spaces, and common punctuation
// No newlines, quotes, blockquotes, or heading markers
const PLAIN_CHARS_PATTERN = /^[\p{L}\p{M}\p{N} .,;:()%/\-'&+]+$/u;

/**
 * Normalize text: trim, collapse repeated spaces for consistent digests.
 */
function normalizeText(text: string): string {
  return text.trim().replace(/ {2,}/g, " ");
}

/**
 * Validate single-line plain text.
 * Returns error message if invalid, undefined if valid.
 */
function validatePlainText(text: string, fieldName: string): string | undefined {
  const normalized = normalizeText(text);
  if (!PLAIN_CHARS_PATTERN.test(normalized)) {
    return `${fieldName} contains disallowed characters. Only letters, numbers, spaces, and basic punctuation (.,;:()%/-'&+) are allowed. No newlines, quotes, or special formatting.`;
  }
  return undefined;
}

const UpdatePlaybookInput = z
  .object({
    monthly_sales_target: z
      .number()
      .min(0)
      .max(1_000_000_000)
      .optional()
      .describe("Monthly sales target amount (0 to clear the target)."),
    target_currency: z
      .string()
      .length(3)
      .regex(/^[A-Z]{3}$/)
      .optional()
      .describe("Three-letter currency code (e.g., USD, PKR, EUR)."),
    product_terms: z
      .record(z.string().max(MAX_TERM_LENGTH), z.string().max(MAX_DEFINITION_LENGTH))
      .optional()
      .describe(
        `Product terminology as key-value pairs. Max ${MAX_PRODUCT_TERMS} terms, ${MAX_TERM_LENGTH} chars per term, ${MAX_DEFINITION_LENGTH} chars per definition.`
      )
      .refine(
        (terms) => {
          if (!terms) return true;
          if (Object.keys(terms).length > MAX_PRODUCT_TERMS) return false;

          // Validate all keys and values
          for (const [key, value] of Object.entries(terms)) {
            if (validatePlainText(key, "Term")) return false;
            if (validatePlainText(value, "Definition")) return false;
          }
          return true;
        },
        {
          message: `Product terms must contain only plain characters (letters, numbers, spaces, and basic punctuation). No newlines, quotes, or special formatting allowed.`,
        }
      ),
    signoff_steps: z
      .array(z.string().min(1).max(MAX_STEP_LENGTH))
      .max(MAX_SIGNOFF_STEPS)
      .optional()
      .describe(
        `Sign-off checklist steps. Max ${MAX_SIGNOFF_STEPS} steps, ${MAX_STEP_LENGTH} chars each.`
      )
      .refine(
        (steps) => {
          if (!steps) return true;
          // Validate each step
          for (const step of steps) {
            if (validatePlainText(step, "Sign-off step")) return false;
          }
          return true;
        },
        {
          message: `Sign-off steps must contain only plain characters (letters, numbers, spaces, and basic punctuation). No newlines, quotes, or special formatting allowed.`,
        }
      ),
  })
  .strict()
  .refine(
    (data) =>
      data.monthly_sales_target !== undefined ||
      data.target_currency !== undefined ||
      data.product_terms !== undefined ||
      data.signoff_steps !== undefined,
    "At least one field must be provided."
  );

const UpdatePlaybookOutput = z.object({
  success: z.boolean(),
  message: z.string(),
  updated_fields: z.array(z.string()),
});

/**
 * Registers the admin-only update_company_playbook tool.
 * Stores playbook settings (sales targets, product terms, sign-off steps) as plain data
 * in the database, scoped to the caller's company (never takes company ID as input).
 */
export function registerPlaybookTool(server: McpServer, caller: Caller): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Updates your company's playbook settings: monthly sales target, product terminology, and sign-off steps. " +
        "These are stored as plain data and rendered into the company-playbook skill for reference in monthly reviews. " +
        "Only company admins may use this tool; members get a permission error. " +
        `Limits: ${MAX_PRODUCT_TERMS} product terms, ${MAX_SIGNOFF_STEPS} sign-off steps. ` +
        "Only plain text allowed (no formatting, newlines, or quotes).",
      inputSchema: UpdatePlaybookInput,
      outputSchema: UpdatePlaybookOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, ...closedWorld },
    },
    async (input) => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      // Admin-only check
      if (caller.role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can update the playbook. Your role is member. Ask an admin of your company.",
            },
          ],
          isError: true,
        };
      }

      try {
        // Normalize text inputs for consistent digests
        let normalizedProductTerms: Record<string, string> | undefined;
        if (input.product_terms) {
          normalizedProductTerms = {};
          for (const [key, value] of Object.entries(input.product_terms)) {
            normalizedProductTerms[normalizeText(key)] = normalizeText(value);
          }
        }

        let normalizedSignoffSteps: string[] | undefined;
        if (input.signoff_steps) {
          normalizedSignoffSteps = input.signoff_steps.map(normalizeText);
        }

        const updatedFields: string[] = [];

        await forTenant(
          caller,
          async (client) => {
            // Check if playbook exists
            const existing = await client.query(
              "SELECT id FROM company_playbooks WHERE org_id = $1",
              [caller.orgId]
            );

            if (existing.rows.length === 0) {
              // Insert new playbook
              await client.query(
                `INSERT INTO company_playbooks (org_id, monthly_sales_target, target_currency, product_terms, signoff_steps, updated_by)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [
                  caller.orgId,
                  input.monthly_sales_target ?? null,
                  input.target_currency ?? "USD",
                  normalizedProductTerms ? JSON.stringify(normalizedProductTerms) : null,
                  normalizedSignoffSteps ?? null,
                  caller.userId,
                ]
              );

              if (input.monthly_sales_target !== undefined)
                updatedFields.push("monthly_sales_target");
              if (input.target_currency !== undefined) updatedFields.push("target_currency");
              if (input.product_terms !== undefined) updatedFields.push("product_terms");
              if (input.signoff_steps !== undefined) updatedFields.push("signoff_steps");
            } else {
              // Update existing playbook (only provided fields)
              const updates: string[] = [];
              const values: any[] = [];
              let paramIndex = 1;

              if (input.monthly_sales_target !== undefined) {
                updates.push(`monthly_sales_target = $${paramIndex++}`);
                values.push(input.monthly_sales_target);
                updatedFields.push("monthly_sales_target");
              }

              if (input.target_currency !== undefined) {
                updates.push(`target_currency = $${paramIndex++}`);
                values.push(input.target_currency);
                updatedFields.push("target_currency");
              }

              if (input.product_terms !== undefined) {
                updates.push(`product_terms = $${paramIndex++}`);
                values.push(JSON.stringify(normalizedProductTerms));
                updatedFields.push("product_terms");
              }

              if (input.signoff_steps !== undefined) {
                updates.push(`signoff_steps = $${paramIndex++}`);
                values.push(normalizedSignoffSteps);
                updatedFields.push("signoff_steps");
              }

              updates.push(`updated_at = NOW()`);
              updates.push(`updated_by = $${paramIndex++}`);
              values.push(caller.userId);

              values.push(caller.orgId);

              await client.query(
                `UPDATE company_playbooks SET ${updates.join(", ")} WHERE org_id = $${paramIndex}`,
                values
              );
            }
          },
          { write: true }
        );

        const message =
          `Company playbook updated. Changed: ${updatedFields.join(", ")}. ` +
          `The company-playbook skill will reflect these changes on the next skills/list.`;

        return {
          content: [{ type: "text", text: message }],
          structuredContent: {
            success: true,
            message,
            updated_fields: updatedFields,
          },
        };
      } catch (error) {
        const err = safeError(error);
        console.error("update_company_playbook failed", err);

        return {
          content: [
            {
              type: "text",
              text: `Failed to update company playbook: ${err.message}. Try again in a moment.`,
            },
          ],
          isError: true,
        };
      }
    }
  );
}
