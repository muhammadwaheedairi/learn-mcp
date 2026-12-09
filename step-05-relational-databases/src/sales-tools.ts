import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { withDb } from "./db";
import type { Caller } from "./identity";
import { BusinessQuestion, QUESTIONS } from "./sales-questions";

// All three tools are read-only and run fixed SQL we wrote. The company is
// always $1 and comes from the verified caller, never from tool input.
const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

type Row = Record<string, unknown>;
const rowsSchema = z.array(z.record(z.string(), z.unknown()));

// One read-only transaction per tool call: even a SQL mistake of ours could
// not change data, and a slow query is stopped after 5 seconds.
function readOnlyQuery<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  return withDb(env, async (client) => {
    await client.query("BEGIN READ ONLY");
    try {
      await client.query("SET LOCAL statement_timeout = 5000");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

// The real error goes to our logs; the model gets a plain next step.
function unavailable(tool: string, error: unknown) {
  console.error(`${tool} failed`, error);
  return {
    content: [
      {
        type: "text" as const,
        text: "The sales database could not answer just now. Nothing was changed. Try the same call again in a moment.",
      },
    ],
    isError: true,
  };
}

export function registerSalesTools(server: McpServer, caller: Caller): void {
  // ---------- describe_schema ----------
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Lists the tables of the sales database with their columns, primary keys and foreign keys. " +
        "Use it when the user asks how the data is organised, what a table holds, or how tables link. " +
        "Schema 'sales' is the clean design (default); 'staging' is the original flat spreadsheet. " +
        "It shows structure only, never any rows; use answer_business_question for numbers.",
      inputSchema: z.object({
        schema: z
          .enum(["sales", "staging"])
          .default("sales")
          .describe(
            "'sales' for the normalized tables (default), 'staging' for the flat spreadsheet table.",
          ),
      }),
      outputSchema: z.object({
        schema: z.string(),
        tables: z.array(
          z.object({
            name: z.string(),
            columns: z.array(
              z.object({
                name: z.string(),
                type: z.string(),
                nullable: z.boolean(),
              }),
            ),
            primaryKey: z.array(z.string()),
            foreignKeys: z.array(
              z.object({
                columns: z.array(z.string()),
                references: z.string(),
                referencedColumns: z.array(z.string()),
              }),
            ),
          }),
        ),
      }),
      annotations: { title: "Describe the sales database", ...readOnly },
    },
    async ({ schema }) => {
      try {
        const { cols, cons } = await readOnlyQuery(async (client) => {
          const cols = await client.query(
            `SELECT table_name::text AS table_name, column_name::text AS column_name,
                    data_type::text AS data_type, (is_nullable = 'YES') AS nullable
               FROM information_schema.columns
              WHERE table_schema = $1
              ORDER BY table_name, ordinal_position`,
            [schema],
          );
          // Composite keys (company + id) need pg_constraint, not information_schema.
          const cons = await client.query(
            `SELECT cl.relname::text AS table_name, c.contype::text AS kind,
                    (SELECT array_agg(a.attname::text ORDER BY k.ord)
                       FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS cols,
                    (rn.nspname || '.' || rcl.relname)::text AS ref_table,
                    (SELECT array_agg(a.attname::text ORDER BY k.ord)
                       FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                       JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS ref_cols
               FROM pg_constraint c
               JOIN pg_class cl ON cl.oid = c.conrelid
               JOIN pg_namespace n ON n.oid = cl.relnamespace
               LEFT JOIN pg_class rcl ON rcl.oid = c.confrelid
               LEFT JOIN pg_namespace rn ON rn.oid = rcl.relnamespace
              WHERE c.contype IN ('p', 'f') AND n.nspname = $1
              ORDER BY cl.relname, c.conname`,
            [schema],
          );
          return { cols: cols.rows, cons: cons.rows };
        });

        const names = [...new Set(cols.map((r) => r.table_name as string))];
        const tables = names.map((name) => ({
          name,
          columns: cols
            .filter((r) => r.table_name === name)
            .map((r) => ({
              name: r.column_name as string,
              type: r.data_type as string,
              nullable: r.nullable as boolean,
            })),
          primaryKey: (cons.find((r) => r.table_name === name && r.kind === "p")
            ?.cols ?? []) as string[],
          foreignKeys: cons
            .filter((r) => r.table_name === name && r.kind === "f")
            .map((r) => ({
              columns: r.cols as string[],
              references: r.ref_table as string,
              referencedColumns: r.ref_cols as string[],
            })),
        }));

        const text = tables
          .map(
            (t) =>
              `${schema}.${t.name} (${t.columns.map((c) => c.name).join(", ")}) key: ${t.primaryKey.join(", ") || "none"}` +
              t.foreignKeys
                .map((f) => `; ${f.columns.join(",")} -> ${f.references}`)
                .join(""),
          )
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text: `${tables.length} table(s) in schema ${schema}:\n${text}`,
            },
          ],
          structuredContent: { schema, tables },
        };
      } catch (error) {
        return unavailable("describe_schema", error);
      }
    },
  );

  // ---------- answer_business_question ----------
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answers one of ten fixed sales questions for the user's own company: monthly_revenue, top_products, best_customers, " +
        "revenue_by_category, orders_by_city, average_order_value, repeat_customers, total_revenue, products_per_category, orders_per_customer. " +
        "Use it for any question about sales numbers. Revenue means quantity times the price at the time of sale. " +
        "It cannot answer anything outside these ten; for how the data is built use describe_schema.",
      inputSchema: z.object({ question: BusinessQuestion }),
      outputSchema: z.object({ question: z.string(), results: rowsSchema }),
      annotations: { title: "Answer a sales question", ...readOnly },
    },
    async ({ question }) => {
      try {
        const out = await readOnlyQuery(async (client) => {
          // SUM/AVG questions return one NULL row even with no sales,
          // so ask directly whether this company has any sales at all.
          const hasSales = (
            await client.query(
              "SELECT EXISTS (SELECT 1 FROM sales.order_items WHERE org_id = $1) AS has_sales",
              [caller.orgId],
            )
          ).rows[0]?.has_sales as boolean;
          if (!hasSales) return { hasSales, rows: [] as Row[] };
          const rows = (
            await client.query(QUESTIONS[question].normalized, [caller.orgId])
          ).rows as Row[];
          return { hasSales, rows };
        });

        if (!out.hasSales) {
          return {
            content: [
              {
                type: "text",
                text: `No sales data found for your company for ${question}. The company may not have any sales loaded yet.`,
              },
            ],
            isError: true,
          };
        }
        if (out.rows.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: `${QUESTIONS[question].summary} No rows match for your company.`,
              },
            ],
            structuredContent: { question, results: [] },
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `${QUESTIONS[question].summary} (${out.rows.length} row(s))\n${JSON.stringify(out.rows, null, 2)}`,
            },
          ],
          structuredContent: { question, results: out.rows },
        };
      } catch (error) {
        return unavailable("answer_business_question", error);
      }
    },
  );

  // ---------- compare_designs ----------
  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat and normalized designs",
      description:
        "Runs the same sales question on the original flat spreadsheet and on the normalized tables, and reports whether the flat answer is correct, fragile or wrong, " +
        "plus the anomalies found in the user's own flat data. " +
        "Use it when the user asks why the spreadsheet was a problem or why the data was redesigned. " +
        "For just the answer to a sales question use answer_business_question.",
      inputSchema: z.object({ question: BusinessQuestion }),
      outputSchema: z.object({
        question: z.string(),
        verdict: z.enum(["correct", "fragile", "wrong", "failed"]),
        explanation: z.string(),
        normalized: rowsSchema,
        flat: rowsSchema,
        anomalies: z.array(
          z.object({
            name: z.string(),
            count: z.number(),
            meaning: z.string(),
          }),
        ),
      }),
      annotations: {
        title: "Compare flat and normalized designs",
        ...readOnly,
      },
    },
    async ({ question }) => {
      try {
        const out = await readOnlyQuery(async (client) => {
          const stats = (
            await client.query(
              `SELECT (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat_rows,
                      (SELECT count(*)::int FROM (SELECT 1 FROM staging.flat_sales WHERE org_id = $1
                         GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1) x) AS multi_city,
                      (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%;%') AS multi_product`,
              [caller.orgId],
            )
          ).rows[0] as {
            flat_rows: number;
            multi_city: number;
            multi_product: number;
          };
          if (stats.flat_rows === 0)
            return {
              stats,
              normalized: [] as Row[],
              flat: [] as Row[],
              flatFailed: false,
            };

          const normalized = (
            await client.query(QUESTIONS[question].normalized, [caller.orgId])
          ).rows as Row[];
          // A failing flat query must not hide the normalized answer, so it
          // runs in a savepoint and its failure becomes the verdict "failed".
          let flat: Row[] = [];
          let flatFailed = false;
          await client.query("SAVEPOINT flat_try");
          try {
            flat = (
              await client.query(QUESTIONS[question].flat, [caller.orgId])
            ).rows as Row[];
            await client.query("RELEASE SAVEPOINT flat_try");
          } catch (error) {
            console.error("compare_designs flat query failed", error);
            flatFailed = true;
            await client.query("ROLLBACK TO SAVEPOINT flat_try");
          }
          return { stats, normalized, flat, flatFailed };
        });

        if (out.stats.flat_rows === 0) {
          return {
            content: [
              {
                type: "text",
                text: "Your company has no flat spreadsheet rows to compare. Load the sample sales data first.",
              },
            ],
            isError: true,
          };
        }

        const same =
          !out.flatFailed &&
          JSON.stringify(out.flat) === JSON.stringify(out.normalized);
        const verdict = out.flatFailed
          ? "failed"
          : !same
            ? "wrong"
            : out.stats.multi_product > 0
              ? "fragile"
              : "correct";
        const explanation = {
          failed: "The flat query failed on this data.",
          wrong:
            "The flat table gives a different answer than the normalized tables, because the same fact is repeated and can disagree.",
          fragile:
            "The answers match, but only because the flat query splits cells like 'A; B' by hand. Any change in how cells are written would break it.",
          correct:
            "Both designs give the same answer, and no cell needed splitting.",
        }[verdict];

        const anomalies = [
          {
            name: "customers_with_several_cities",
            count: out.stats.multi_city,
            meaning:
              "Customers whose city differs between spreadsheet rows (update anomaly).",
          },
          {
            name: "rows_with_several_products",
            count: out.stats.multi_product,
            meaning:
              "Rows that break first normal form: two products in one cell.",
          },
          {
            name: "question_answers_differ",
            count: same || out.flatFailed ? 0 : 1,
            meaning:
              "1 means this question gave different answers in the two designs.",
          },
        ];

        return {
          content: [
            {
              type: "text",
              text: `${question}: flat design is ${verdict}. ${explanation}\nAnomalies: ${anomalies.map((a) => `${a.name}=${a.count}`).join(", ")}`,
            },
          ],
          structuredContent: {
            question,
            verdict,
            explanation,
            normalized: out.normalized,
            flat: out.flat,
            anomalies,
          },
        };
      } catch (error) {
        return unavailable("compare_designs", error);
      }
    },
  );
}
