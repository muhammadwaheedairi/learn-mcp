# Reference docs for step 8 (the only source of truth)

If something is not in these files, say "not in reference-docs" and ask. Never guess.
Names differ: the book's lab uses tenant_id and AP_EMBEDDINGS. This step uses org_id and WORKERS_AI_API_TOKEN as the step 8 README says. The README wins on names.

## Book
- book-19-13-retrieval-from-zero.md : passages, embeddings, similarity search, index, one company per search
- book-19-14-embeddings-and-pgvector.md : cosine distance, what embeddings miss, search by words beside meaning, vector cost
- book-19-15-cite-or-abstain.md : citations, threshold, abstaining
- book-19-16-measuring-retrieval.md : fixed question set that fails the build
- book-F4-field-guide.md : whole field guide. Embeddings part: bge-m3, dimensions (1,024), AI binding call, free allowance, test embedder, distance operators, HNSW, EXPLAIN, hybrid search
- book-19-08-rls-refresh.md and book-19-09-one-company-per-transaction.md : row-level security refresh

## Official docs
- neon-pgvector.md : vector extension, type, operators, indexes
- workers-ai-bge-m3.md : model card (dimensions are NOT here, see F4)
- workers-ai-bindings.md : the AI binding
- workers-ai-pricing.md : free allowance and cost
- postgres-fts-intro.md and postgres-fts-ranking.md : search by words
- ../AGENTS.md : stack rules and 'Copying a step'. Says the AI binding is used from step 8, but the syntax for cloudflare.config.ts is NOT there
