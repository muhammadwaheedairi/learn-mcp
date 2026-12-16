// Embeddings: Workers AI bge-m3 (1,024 dimensions) with a test embedder for CI.
// Book lessons 19.13 to 19.16, Field guide F4.

import { z } from "zod";

const DIMENSIONS = 1024;
const MODEL = "@cf/baai/bge-m3";

/**
 * Embeds text using Workers AI bge-m3 (1,024 dimensions).
 * Fails loudly if any vector has the wrong number of dimensions.
 *
 * @param ai - The AI binding (env.AI in Worker, or REST API caller in scripts). Pass { run: () => { throw new Error("test mode") } } for test embedder.
 * @param texts - Text(s) to embed (string or array)
 * @param provider - Optional provider override: "test" or "workers-ai". Defaults to "workers-ai". In Worker, read from env.EMBEDDINGS_PROVIDER.
 * @returns Array of embeddings, one per input text
 */
export async function embed(
  ai: { run: (model: string, input: { text: string | string[] }) => Promise<unknown> },
  texts: string | string[],
  provider?: string
): Promise<number[][]> {
  const input = Array.isArray(texts) ? texts : [texts];

  if (provider === "test") {
    // Deterministic test embedder: needs no network, same output every time
    return input.map(text => testEmbed(text));
  }

  // Workers AI bge-m3 (handles both Worker binding { data } and REST API { result: { data } })
  const raw = await ai.run(MODEL, { text: input }) as {
    data?: number[][];
    result?: {
      data?: number[][];
      shape?: number[];
    };
    success?: boolean;
    errors?: unknown[];
  };

  if (raw.success === false || raw.errors?.length) {
    throw new Error(`Workers AI error: ${JSON.stringify(raw.errors)}`);
  }

  const embeddings = raw.data ?? raw.result?.data;

  if (!embeddings) {
    throw new Error(`Workers AI returned no data: ${JSON.stringify(raw)}`);
  }

  // Validate dimensions: every vector must have exactly 1,024 numbers
  for (let i = 0; i < embeddings.length; i++) {
    const vector = embeddings[i];
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new Error(
        `Embedding ${i} has ${vector?.length ?? 0} dimensions, expected ${DIMENSIONS}. ` +
        `Model: ${MODEL}. This is a fatal error: the vector type in the database ` +
        `is vector(${DIMENSIONS}), and storing a different size will fail.`
      );
    }
  }

  return embeddings;
}

/**
 * Test embedder: deterministic, no network, for unit tests and CI.
 * Uses a simple word-to-dimension mapping so related words have similar embeddings.
 * Each semantic group gets its own non-overlapping dimension range.
 */
function testEmbed(text: string): number[] {
  // Strip punctuation and split by whitespace
  const words = text.toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(w => w.length > 0);
  const vector = new Array(DIMENSIONS).fill(0);

  // Lexicon with non-overlapping dimension ranges per concept group
  const lexicon: Record<string, number[]> = {
    // Discounts (dimensions 0-9)
    "discount": [0, 1, 2],
    "discounts": [0, 1, 2],
    "volume": [0, 1, 3],
    "percent": [0, 2, 3],

    // Returns (dimensions 10-19)
    "return": [10, 11, 12],
    "returns": [10, 11, 12],
    "refund": [10, 11, 13],
    "back": [10, 12, 13],
    "send": [10, 11, 14],

    // Products/items (dimensions 20-29)
    "product": [20, 21, 22],
    "products": [20, 21, 22],
    "item": [20, 21, 23],
    "something": [20, 22, 23],
    "opened": [20, 24, 25],
    "laptop": [20, 26, 27],
    "electronics": [20, 26, 28],
    "equipment": [20, 26, 29],

    // Time periods (dimensions 30-39)
    "days": [30, 31, 32],
    "within": [30, 31, 33],
    "long": [30, 32, 33],
    "many": [30, 31, 34],

    // Credit/Payment (dimensions 40-49)
    "credit": [40, 41, 42],
    "payment": [40, 41, 43],
    "pay": [40, 43, 44],
    "paid": [40, 43, 44],
    "late": [40, 45, 46],
    "overdue": [40, 45, 47],

    // Terms (dimensions 50-59)
    "terms": [50, 51, 52],
    "policy": [50, 51, 53],

    // Orders (dimensions 60-69)
    "order": [60, 61, 62],
    "orders": [60, 61, 62],
    "purchase": [60, 61, 63],
    "over": [60, 62, 64],

    // Business/Customer (dimensions 70-79)
    "business": [70, 71, 72],
    "businesses": [70, 71, 72],
    "customer": [70, 71, 73],
    "customers": [70, 71, 73],
    "new": [70, 74, 75],

    // Actions (dimensions 80-89)
    "get": [80, 81, 82],
    "offer": [80, 81, 83],
    "apply": [80, 84, 85],
    "contact": [80, 84, 86],

    // Questions (dimensions 90-99)
    "what": [90, 91, 92],
    "how": [90, 91, 93],
    "who": [90, 91, 94],
    "can": [90, 95, 96],
    "do": [90, 95, 97],

    // Off-topic markers (dimensions 100-109)
    "shipping": [100, 101, 102],
    "international": [100, 103, 104],
    "installation": [105, 106, 107],
    "services": [105, 106, 108],

    // Account/application (dimensions 40-49, overlaps with credit)
    "account": [40, 41, 48],
    "application": [40, 41, 49],
    "applications": [40, 41, 49],
    "require": [40, 42, 49],
    "references": [80, 84, 86, 48],  // Related to both contact and application
  };

  // Set dimensions based on words present
  for (const word of words) {
    const dims = lexicon[word];
    if (dims) {
      for (const dim of dims) {
        if (dim < DIMENSIONS) {
          vector[dim] = 1;
        }
      }
    }
  }

  // Normalize to unit length (cosine distance ignores length)
  const length = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (length > 0) {
    return vector.map(v => v / length);
  }

  // All-zero vector for unknown text
  return vector;
}

/**
 * Similarity threshold: passages below this score are ignored and the search abstains.
 * Tuned from the question set in evals/retrieval.json (step 08 prompt 7).
 * Test embedder uses 0.45, real Workers AI model uses 0.5.
 */
export function getSimilarityThreshold(provider?: string): number {
  return provider === "test" ? 0.45 : 0.5;
}

/**
 * Why the question and passages must use the same model:
 *
 * Different embedding models put meanings in different places in their
 * vector spaces. Model A might put "discount" at dimension 42, while
 * Model B puts it at dimension 108. If you embed passages with Model A
 * and the question with Model B, their vectors point in completely
 * different directions, so cosine distance can't compare them.
 *
 * The search compares the question's embedding to each passage's embedding
 * using cosine distance (<=>). This only works when both embeddings come
 * from the same model's space.
 *
 * Source: book-19-14-embeddings-and-pgvector.md line 20:
 * "The same model must embed the question and the passages. Two models
 * put meanings in different places, so their numbers cannot be compared."
 */
