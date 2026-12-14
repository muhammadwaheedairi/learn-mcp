// Embeddings: Workers AI bge-m3 (1,024 dimensions) with a test embedder for CI.
// Book lessons 19.13 to 19.16, Field guide F4.

import { z } from "zod";

const DIMENSIONS = 1024;
const MODEL = "@cf/baai/bge-m3";

// Environment variable selects the embedder: "test" or "workers-ai" (default)
const EMBEDDER = process.env.EMBEDDINGS_PROVIDER || "workers-ai";

/**
 * Embeds text using Workers AI bge-m3 (1,024 dimensions).
 * Fails loudly if any vector has the wrong number of dimensions.
 *
 * @param ai - The AI binding (env.AI in Worker, or REST API caller in scripts)
 * @param texts - Text(s) to embed (string or array)
 * @returns Array of embeddings, one per input text
 */
export async function embed(
  ai: { run: (model: string, input: { text: string | string[] }) => Promise<unknown> },
  texts: string | string[]
): Promise<number[][]> {
  const input = Array.isArray(texts) ? texts : [texts];

  if (EMBEDDER === "test") {
    // Deterministic test embedder: needs no network, same output every time
    return input.map(text => testEmbed(text));
  }

  // Workers AI bge-m3
  const result = await ai.run(MODEL, { text: input }) as {
    result?: {
      data?: number[][];
      shape?: number[];
    };
    success?: boolean;
    errors?: unknown[];
  };

  if (!result.success || result.errors?.length) {
    throw new Error(`Workers AI error: ${JSON.stringify(result.errors)}`);
  }

  if (!result.result?.data) {
    throw new Error(`Workers AI returned no data: ${JSON.stringify(result)}`);
  }

  const embeddings = result.result.data;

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
 * Uses a simple word-to-dimension mapping so "PO" and "purchase order"
 * land close together (book F4 line 135).
 */
function testEmbed(text: string): number[] {
  const words = text.toLowerCase().split(/\s+/);
  const vector = new Array(DIMENSIONS).fill(0);

  // Simple lexicon: map common words to dimensions
  const lexicon: Record<string, number[]> = {
    "discount": [0, 10, 20],
    "discounts": [0, 10, 20],
    "return": [1, 11, 21],
    "returns": [1, 11, 21],
    "credit": [2, 12, 22],
    "payment": [3, 13, 23],
    "terms": [4, 14, 24],
    "policy": [5, 15, 25],
    "order": [6, 16, 26],
    "purchase": [6, 16, 26],  // Same as "order"
    "po": [6, 16, 26],        // Same as "purchase order"
    "customer": [7, 17, 27],
    "product": [8, 18, 28],
    "price": [9, 19, 29],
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
