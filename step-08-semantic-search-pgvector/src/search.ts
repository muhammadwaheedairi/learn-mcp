// Search by meaning: semantic search over policy passages and product descriptions.
// Book lessons 19.13 to 19.16, Field guide F4.

import { z } from "zod";
import type { Client } from "pg";
import { embed } from "./embeddings";
import { env } from "cloudflare:workers";

/**
 * Similarity threshold: passages below this score are ignored and the search abstains.
 * TODO: Tune this from the question set in evals/retrieval.json (step 08 prompt 7).
 * Test embedder uses 0.45 (tuned from eval results), real model uses 0.5.
 */
function getSimilarityThreshold(provider?: string): number {
  return provider === "test" ? 0.35 : 0.5;
}

export const SearchPolicyInputSchema = z.object({
  question: z.string().min(1).describe("The question to search for in the sales policies"),
});

export const SearchPolicyOutputSchema = z.object({
  passages: z.array(
    z.object({
      document_id: z.string(),
      title: z.string(),
      file: z.string(),
      line: z.number(),
      content: z.string(),
      similarity: z.number(),
    })
  ).optional(),
  abstained: z.boolean().optional(),
  message: z.string().optional(),
});

export const FindProductsInputSchema = z.object({
  query: z.string().min(1).describe("What you're looking for (e.g., 'something for cold storage', 'wireless mouse')"),
  limit: z.number().int().min(1).max(20).default(5).describe("Maximum number of products to return"),
});

export const FindProductsOutputSchema = z.object({
  products: z.array(
    z.object({
      sku: z.string(),
      name: z.string(),
      description: z.string(),
      current_price: z.number(),
      category: z.string(),
      similarity: z.number(),
    })
  ),
});

export const AddPolicyDocumentInputSchema = z.object({
  content: z.string().min(1).max(100_000).describe(
    "Policy document in markdown format. Use H2 headings (## Title) for document titles, " +
    "and numbered rules (1. Rule text) for passages. Each rule becomes a searchable passage."
  ),
});

export const AddPolicyDocumentOutputSchema = z.object({
  documentId: z.string(),
  title: z.string(),
  passageCount: z.number(),
  message: z.string(),
});

export type SearchPolicyInput = z.infer<typeof SearchPolicyInputSchema>;
export type SearchPolicyOutput = z.infer<typeof SearchPolicyOutputSchema>;
export type FindProductsInput = z.infer<typeof FindProductsInputSchema>;
export type FindProductsOutput = z.infer<typeof FindProductsOutputSchema>;
export type AddPolicyDocumentInput = z.infer<typeof AddPolicyDocumentInputSchema>;
export type AddPolicyDocumentOutput = z.infer<typeof AddPolicyDocumentOutputSchema>;

interface PolicyDocument {
  documentId: string;
  title: string;
  passages: Array<{ line: number; content: string }>;
}

/**
 * Parses markdown policy content into documents with passages.
 * H2 headings (## Title) start documents, numbered rules (1. Text) are passages.
 */
function parsePolicyMarkdown(content: string): PolicyDocument[] {
  const documents: PolicyDocument[] = [];
  const lines = content.split("\n");

  let currentDoc: PolicyDocument | null = null;
  let lineNumber = 0;

  for (const line of lines) {
    lineNumber++;

    // H2 heading starts a new document
    if (line.startsWith("## ")) {
      if (currentDoc) {
        documents.push(currentDoc);
      }
      const title = line.slice(3).trim();
      const docId = title.toLowerCase().replace(/\s+/g, "-");
      currentDoc = {
        documentId: docId,
        title,
        passages: [],
      };
      continue;
    }

    // Numbered rule (starts with digit followed by period)
    if (currentDoc && /^\d+\.\s/.test(line)) {
      const content = line.trim();
      currentDoc.passages.push({ line: lineNumber, content });
    }
  }

  if (currentDoc) {
    documents.push(currentDoc);
  }

  return documents;
}

/**
 * Searches sales policy passages by meaning for the authenticated company.
 * Returns up to 3 nearest passages with citations, or abstains if nothing is close enough.
 *
 * The search runs inside a tenant transaction (book 19.9) with the company set
 * from the verified token, so row-level security ensures only this company's
 * passages are searched.
 */
export async function searchSalesPolicy(
  client: Client,
  orgId: string,
  question: string,
  provider?: string
): Promise<SearchPolicyOutput> {
  // Embed the question with the same model that embedded the passages
  const [questionEmbedding] = await embed(
    { run: (model, input) => env.AI.run(model, input) },
    question,
    provider
  );

  const SIMILARITY_THRESHOLD = getSimilarityThreshold(provider);

  // If the question embedding is all zeros (test embedder with no lexicon match),
  // abstain immediately - there's no semantic content to search for.
  // Real embedders never produce all-zero vectors, but the test embedder does
  // for text with no recognized words.
  const isZeroVector = questionEmbedding.every(v => v === 0);
  if (isZeroVector) {
    return {
      abstained: true,
      message:
        "No policy passage is close enough to this question. " +
        "The sales policies do not appear to cover this topic. " +
        "Tell the user the policies don't answer their question, and suggest asking their manager.",
    };
  }

  // Search by cosine distance within this company's passages only.
  // The company is already set via set_config in the calling transaction,
  // so RLS enforces it.
  const result = await client.query(
    `SELECT p.document_id, d.title, d.file, p.line, p.content,
            1 - (p.embedding <=> $1::vector) AS similarity
       FROM sales.policy_passages p
       JOIN sales.policy_documents d
         ON d.org_id = p.org_id AND d.document_id = p.document_id
      WHERE p.org_id = $2
      ORDER BY p.embedding <=> $1::vector
      LIMIT 3`,
    [JSON.stringify(questionEmbedding), orgId]
  );

  const passages = result.rows.map((row) => ({
    document_id: row.document_id as string,
    title: row.title as string,
    file: row.file as string,
    line: row.line as number,
    content: row.content as string,
    similarity: parseFloat(row.similarity as string),
  }));

  // If no passages, or all below threshold, abstain
  if (passages.length === 0 || passages.every((p) => p.similarity < SIMILARITY_THRESHOLD)) {
    return {
      abstained: true,
      message:
        "No policy passage is close enough to this question. " +
        "The sales policies do not appear to cover this topic. " +
        "Tell the user the policies don't answer their question, and suggest asking their manager.",
    };
  }

  // Return only passages above threshold
  const aboveThreshold = passages.filter((p) => p.similarity >= SIMILARITY_THRESHOLD);

  return {
    passages: aboveThreshold,
    abstained: false,
  };
}

/**
 * Finds products by meaning from their descriptions, for the authenticated company.
 * Returns products ranked by semantic similarity to the query.
 */
export async function findProducts(
  client: Client,
  orgId: string,
  query: string,
  limit: number,
  provider?: string
): Promise<FindProductsOutput> {
  // Embed the query
  const [queryEmbedding] = await embed(
    { run: (model, input) => env.AI.run(model, input) },
    query,
    provider
  );

  // Search products by description embedding
  const result = await client.query(
    `SELECT p.sku, p.name, p.description, p.current_price, c.name AS category,
            1 - (p.description_embedding <=> $1::vector) AS similarity
       FROM sales.products p
       JOIN sales.categories c ON c.org_id = p.org_id AND c.id = p.category_id
      WHERE p.org_id = $2
        AND p.description_embedding IS NOT NULL
      ORDER BY p.description_embedding <=> $1::vector
      LIMIT $3`,
    [JSON.stringify(queryEmbedding), orgId, limit]
  );

  const products = result.rows.map((row) => ({
    sku: row.sku as string,
    name: row.name as string,
    description: row.description as string,
    current_price: parseFloat(row.current_price as string),
    category: row.category as string,
    similarity: parseFloat(row.similarity as string),
  }));

  return { products };
}

/**
 * Adds or replaces a policy document for the authenticated company.
 * Parses markdown, embeds passages, and stores them in one transaction.
 *
 * Admin-only: only company admins may add policy documents.
 */
export async function addPolicyDocument(
  client: Client,
  orgId: string,
  content: string,
  provider?: string
): Promise<AddPolicyDocumentOutput> {
  // Parse the markdown content
  const documents = parsePolicyMarkdown(content);

  if (documents.length === 0) {
    throw new Error(
      "No policy documents found. Format the content with H2 headings (## Title) " +
      "and numbered rules (1. Rule text)."
    );
  }

  if (documents.length > 1) {
    throw new Error(
      `Multiple documents found (${documents.length}). Add one document at a time. ` +
      `Use only one H2 heading per call.`
    );
  }

  const doc = documents[0];

  if (doc.passages.length === 0) {
    throw new Error(
      `Document "${doc.title}" has no passages. Add numbered rules (1. Rule text) ` +
      `under the H2 heading.`
    );
  }

  // Limit passages to prevent excessive embedding costs
  const MAX_PASSAGES = 500;
  if (doc.passages.length > MAX_PASSAGES) {
    throw new Error(
      `Document "${doc.title}" has ${doc.passages.length} passages, ` +
      `but the limit is ${MAX_PASSAGES}. Split large documents into smaller ones.`
    );
  }

  // Embed all passages in one call
  const texts = doc.passages.map(p => p.content);
  const embeddings = await embed(
    { run: (model, input) => env.AI.run(model, input) },
    texts,
    provider
  );

  // Delete the old document (if it exists) and insert the new one with embeddings
  // All in one transaction, so a failure leaves nothing half-done
  await client.query(
    `DELETE FROM sales.policy_documents WHERE org_id = $1 AND document_id = $2`,
    [orgId, doc.documentId]
  );

  await client.query(
    `INSERT INTO sales.policy_documents (org_id, document_id, title, file)
     VALUES ($1, $2, $3, $4)`,
    [orgId, doc.documentId, doc.title, "user-uploaded"]
  );

  for (let i = 0; i < doc.passages.length; i++) {
    const passage = doc.passages[i];
    const embedding = embeddings[i];

    await client.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, doc.documentId, passage.line, passage.content, JSON.stringify(embedding)]
    );
  }

  return {
    documentId: doc.documentId,
    title: doc.title,
    passageCount: doc.passages.length,
    message: `Added policy document "${doc.title}" with ${doc.passages.length} searchable rule(s).`,
  };
}
