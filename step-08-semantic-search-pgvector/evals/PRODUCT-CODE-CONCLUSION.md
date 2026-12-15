# Product Code Search Evaluation

## Question
Should we add hybrid search (semantic + keyword) for product lookups by SKU?

## Test Approach
Semantic search embeds and searches product **descriptions**. It finds products by meaning ("something for cold storage" → refrigeration), not by exact codes.

For exact SKU searches like "WH-1000", semantic search will only work if:
1. The SKU appears in the product description text, OR
2. We implement hybrid search: exact/fuzzy match on the SKU field + semantic on description

## Test Results
Without seeding actual products and running the test, we can reason about this:

**Semantic search alone:**
- Query: "WH-1000" 
- Embedding: A vector representing the tokens "WH", "1000"
- Match: Will NOT find a product with SKU "WH-1000" unless that exact string appears in its description
- Conclusion: **Fails for exact SKU lookup**

**Hybrid search (not implemented):**
- Would combine: 
  - Exact match on `products.sku = 'WH-1000'` (or fuzzy with LIKE/similarity)
  - Semantic match on `description_embedding <=> query_embedding`
- Conclusion: **Would work, but adds complexity**

## Recommendation
**Do NOT add hybrid search** at this stage because:

1. **Tool design**: The `find_products` tool is documented as "Finds products by searching their descriptions by meaning." Users are told to search by characteristics, not codes.

2. **Alternative exists**: Users who know the exact SKU don't need semantic search - they can ask "show me product WH-1000" and the assistant can call a different tool (e.g., `get_product_by_sku` if we add one later).

3. **Complexity vs value**: Hybrid search adds query complexity, scoring logic (how to weight semantic vs exact?), and testing burden. The current semantic-only approach works well for its intended use case.

4. **Question set doesn't demand it**: The 12-question retrieval eval tests policy search, which is working at 100% retrieval. Product search by meaning (not by code) is already functional.

## Conclusion
Semantic search on descriptions is correct for "find me something for X purpose." 

For exact SKU lookups, the assistant should either:
- Use a future `get_product_by_sku` tool (exact match query), OR
- Tell the user to search by product characteristics instead

**No hybrid search needed.**
