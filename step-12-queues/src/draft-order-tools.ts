import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { env } from "cloudflare:workers";
import type { Caller } from "./identity";
import { getUserState, enforceWriteRateLimit } from "./user-state";
import { forTenant } from "./db";
import { createOrderInTransaction } from "./create-order-tool";
import { safeError } from "./safe-error";

const closedWorld = { openWorldHint: false } as const;

function fail(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

function unavailable(tool: string, error: unknown) {
  console.error(`${tool} failed`, safeError(error));
  return {
    content: [
      {
        type: "text" as const,
        text: `${tool} is unavailable right now. Try again in a moment.`,
      },
    ],
    isError: true,
  };
}

export function registerDraftOrderTools(
  server: McpServer,
  caller: Caller,
): void {
  // add_to_draft: adds a product line to the user's draft order in their Durable Object
  server.registerTool(
    "add_to_draft",
    {
      title: "Add product to draft order",
      description:
        "Adds a product (by SKU) and quantity to the user's draft order. " +
        "The draft is kept in the user's own Durable Object, so it persists across requests and survives server restarts. " +
        "If the SKU is already in the draft, the quantity is added to the existing line. " +
        "Use view_draft to see the current draft, and submit_draft to create the order in Neon.",
      inputSchema: z
        .object({
          sku: z.string().min(1).max(100).describe("The product's SKU."),
          quantity: z
            .number()
            .int()
            .min(1)
            .max(10000)
            .describe("How many units to add."),
        })
        .strict(),
      outputSchema: z.object({
        message: z.string(),
        version: z.number(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        ...closedWorld,
      },
    },
    async ({ sku, quantity }) => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      try {
        const stub = getUserState(env, caller);
        const result = await stub.addToDraft(sku, quantity);
        if (!result.ok) {
          return {
            content: [{ type: "text", text: result.message }],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Added ${quantity} × ${sku} to your draft order.`,
            },
          ],
          structuredContent: {
            message: `Added ${quantity} × ${sku}`,
            version: result.version,
          },
        };
      } catch (error) {
        return unavailable("add_to_draft", error);
      }
    },
  );

  // view_draft: shows the current draft order
  server.registerTool(
    "view_draft",
    {
      title: "View draft order",
      description:
        "Shows the user's current draft order: customer email (if set) and all product lines with SKUs and quantities. " +
        "Returns null if there's no draft. The draft is kept in the user's own Durable Object.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        draft: z
          .object({
            customer_email: z.string(),
            lines: z.array(
              z.object({
                sku: z.string(),
                quantity: z.number(),
              }),
            ),
            version: z.number(),
          })
          .nullable(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        ...closedWorld,
      },
    },
    async () => {
      try {
        const stub = getUserState(env, caller);
        const draft = await stub.viewDraft();

        if (!draft) {
          return {
            content: [{ type: "text", text: "You don't have a draft order." }],
            structuredContent: { draft: null },
          };
        }

        const lines = draft.lines
          .map((l) => `  - ${l.quantity} × ${l.sku}`)
          .join("\n");
        const customer = draft.customer_email || "(no customer set)";
        return {
          content: [
            {
              type: "text",
              text: `Draft order:\nCustomer: ${customer}\nLines:\n${lines}`,
            },
          ],
          structuredContent: { draft },
        };
      } catch (error) {
        return unavailable("view_draft", error);
      }
    },
  );

  // clear_draft: deletes the user's draft order
  server.registerTool(
    "clear_draft",
    {
      title: "Clear draft order",
      description:
        "Deletes the user's draft order. Use this when the user wants to start over or abandon a draft. " +
        "Returns a success message even if there was no draft.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        cleared: z.boolean(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        ...closedWorld,
      },
    },
    async () => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      try {
        const stub = getUserState(env, caller);
        const result = await stub.clearDraft();
        return {
          content: [{ type: "text", text: "Draft order cleared." }],
          structuredContent: { cleared: result.cleared },
        };
      } catch (error) {
        return unavailable("clear_draft", error);
      }
    },
  );

  // submit_draft: validates the draft and creates the order in Neon
  server.registerTool(
    "submit_draft",
    {
      title: "Submit draft order",
      description:
        "Validates the user's draft order (customer email and at least 1 line) and creates the order in Neon. " +
        "Uses optimistic concurrency control: if another request modifies the draft while this one is saving, " +
        "the draft is NOT cleared and the tool returns an error asking the user to review and resubmit. " +
        "On success, the draft is cleared and the order is returned with order_number, order_date, customer_email, line_count and total.",
      inputSchema: z
        .object({
          customer_email: z
            .string()
            .email()
            .max(254)
            .describe("The customer's email address."),
        })
        .strict(),
      outputSchema: z.object({
        order_number: z.string().optional(),
        order_date: z.string().optional(),
        customer_email: z.string().optional(),
        line_count: z.number().optional(),
        total: z.string().optional(),
        error: z.string().optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        ...closedWorld,
      },
    },
    async ({ customer_email }) => {
      const rateLimitError = await enforceWriteRateLimit(env, caller);
      if (rateLimitError) return rateLimitError;

      try {
        const stub = getUserState(env, caller);

        // 1. Get the draft and its version
        const draft = await stub.viewDraft();
        if (!draft) {
          return fail(
            "You don't have a draft order. Add products to the draft first.",
          );
        }

        if (draft.lines.length === 0) {
          return fail("Your draft is empty. Add at least one product line.");
        }

        // 2. Set the customer email in the draft
        const { version } = await stub.setDraftCustomer(customer_email);

        // 3. Create the order in Neon (transactional)
        const out = await forTenant(
          caller,
          async (client) => {
            return await createOrderInTransaction(
              client,
              caller.orgId,
              customer_email,
              draft.lines,
            );
          },
          { write: true },
        );

        if ("error" in out && typeof out.error === "string") {
          return fail(out.error);
        }

        if (!("ok" in out)) {
          return fail("Order creation failed unexpectedly.");
        }

        // 4. Clear the draft with optimistic version check
        // If the draft was modified while we were saving (someone added a line in another tab),
        // the version won't match and clearDraft returns conflict: true. In that case, DON'T
        // clear the draft and tell the user to review and resubmit.
        const clearResult = await stub.clearDraft(version);

        if (clearResult.conflict) {
          return fail(
            `Order ${out.ok.order_number} was created, but your draft was modified while saving (someone added a line). ` +
              `Review your draft with view_draft and submit again if needed.`,
          );
        }

        const ok = out.ok;
        return {
          content: [
            {
              type: "text",
              text: `Submitted draft and created order ${ok.order_number} for ${ok.customer_email}: ${ok.line_count} line(s), total ${ok.total}. Draft cleared.`,
            },
          ],
          structuredContent: ok,
        };
      } catch (error) {
        return unavailable("submit_draft", error);
      }
    },
  );
}
