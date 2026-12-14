Source: https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/retrieval-from-zero/

Title: 19.13 How does a search find a rule by its meaning? | The AI Agent Factory

URL Source: https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/retrieval-from-zero/

Markdown Content:
**In everyday life.** Ask a good librarian for "something about getting the van fixed cheaply" and she brings you a book called _Small Vehicle Maintenance on a Budget_. None of your words is in its title. She matched what you meant, not what you said. A card catalog that matches only exact words would have found nothing.

**What you will learn.** How a search by meaning works, from zero, part by part, with every search kept inside one company. You practise it in [Lab 19](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/lab/), Tasks 4 and 13.

**Why it matters.** A search by shared words cannot tell that "PO" and "purchase order" mean the same thing. A search by meaning can, and the answer can cite where it came from.

**One request, start to finish.** Luis asks: "Do we need a PO for a $400 repair?" Cedar Ridge's purchasing policy has the answer in two lines:

*   Line 5: "A purchase order is required for any purchase above $500.00."
*   Line 6: "Purchases of $500.00 or less, such as a small truck repair, may be paid without a purchase order."

[Chapter 17](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/overview/)'s `search_policy` counted how many of the question's words of three letters or more appear in each line. It matches letters, not meaning. Run on Cedar Ridge's policies, it puts an approvals rule first, because that rule's "needs" contains "need" and its "before" contains "for". Line 5, the rule itself, ranks no higher than line 6, because Luis says "PO" and the rule says "purchase order". Now:

1.   **The question is turned into numbers** by a model made for this: a list of 1,024 numbers.
2.   **The database finds the policy lines whose numbers are nearest,** among Cedar Ridge's lines only, under the same row-level security as every other table.
3.   **The two purchasing lines come back first,** each with its document and line number, and the model answers from them, citing both.

### [What are the four parts of retrieval?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/retrieval-from-zero/#what-are-the-four-parts-of-retrieval)

Retrieval has four parts. Each is simple on its own.

*   **Passages.** A long document is split into short pieces, each stored as one row with the document it came from and its line numbers, so every answer can cite exactly where it came from. Splitting is called **chunking**. The lab makes one passage per rule, because Brightline's and Cedar Ridge's policies are short numbered rules, and a rule is what an answer cites.
*   **Embeddings.** An **embeddings model** reads a piece of text and returns a list of numbers, its embedding, placed so that texts with similar meaning get similar numbers. "PO" and "purchase order" land near each other. "Repair" lands near "service visit". The length of the list is the model's number of **dimensions**: the lab's model makes 1,024. Another common model makes 1,536. The column's type must match the model: `vector(1024)`. A list of numbers like this is called a **vector**. With two numbers you could draw it as an arrow on paper, from the corner to the point the two numbers name. Nobody can draw 1,024 directions, but the idea is the same: each embedding is an arrow, and texts with similar meaning have arrows that point in similar directions.
*   **Similarity search.** The distance between two embeddings measures how different their meanings are. The lab uses **cosine distance**, written `<=>` in pgvector. It compares the directions of two arrows and ignores their lengths: 0 means "pointing the same way" and larger means further apart. The search orders the company's passages by distance to the question and takes the nearest few:

```
SELECT p.document_id, d.title, d.file, p.line_start, p.content,
       1 - (p.embedding <=> $2::vector) AS similarity
  FROM policy_passages p
  JOIN policy_documents d ON d.tenant_id = p.tenant_id AND d.document_id = p.document_id
 WHERE p.tenant_id = $1 AND p.embedding_model = $3
 ORDER BY p.embedding <=> $2::vector
 LIMIT $4;
```

In plain words: `$1` is the company, `$2` the question's embedding, `$3` the model's name and `$4` how many to take. Among this company's passages made by this model, order them by distance to the question's embedding (`$2`), nearest first, take the first few, and give each its document's title. `1 - distance` turns the distance into a similarity score, where higher means closer. Two small things in the query: `p` and `d` are short names for the two tables, given in the `FROM` and `JOIN` lines, so `p.content` is the passage's text and `d.title` its document's title. And `$2::vector` tells the database to read the question's embedding, which arrives as text such as `[0.12,-0.03,...]`, as a vector.

![Image 1: A flat chart with two axes, first number and second number. Four arrows start at the corner. The question, do we need a PO for a $400 repair, in red-orange. Close to it on either side, two gold arrows: a purchase order is required above $500, and $500 or less may be paid without a purchase order. A small green arc marks the small angle between them. Far below, a gray arrow: bank changes, confirmed by phone, never by email, with a wide dashed arc from the question. A box: cosine distance compares the directions of two arrows and ignores their lengths, a small angle means distance near zero and similar meaning, a wide angle means a larger distance and a different meaning. A second box: a real embedding has 1,024 numbers, so its arrow points in 1,024 directions, nobody can draw it, the idea is the same.](https://agentfactory.panaversity.org/_next/static/media/chapter-19-vectors-as-arrows.9f4c2d87.png?dpl=dpl_GHAA6DCCcmBLtXko7kCLBMw7FwBY)

_Figure 19.22. An embedding is an arrow. The search finds the passages pointing most nearly the same way as the question._

*   **A vector index.** Ordering every row by distance is fast for a few hundred rows and slow for millions. A vector index finds near neighbors without measuring every row. pgvector's HNSW index (Hierarchical Navigable Small World, a layered map of which vectors are near which) is approximate: it is very fast, and it can, rarely, miss a close neighbor. The lab builds one:

`CREATE INDEX policy_passages_embedding ON policy_passages USING hnsw (embedding vector_cosine_ops);`

In plain words: build an HNSW index on the embedding column. `vector_cosine_ops` tells the index to measure by cosine distance, the same `<=>` the query uses. If the two did not match, the database could not use the index. The query's `ORDER BY` line matters in the same way. pgvector's documentation says the index is used only when a query orders by the distance operator itself, nearest first, with a `LIMIT`.[1](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/retrieval-from-zero/#user-content-fn-pgvector-readme) An agent's tidier `ORDER BY similarity DESC` returns the same rows and can never use the index. At the lab's size the database does not use it yet (below). It is built now so that it is already there when a company grows, because building one later, on a table of millions of rows, is slow and easy to forget.

The tempting design, the one that looks most like 3NF ([19.5](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/third-normal-form-in-detail/)), moves embeddings into their own table, `passage_embeddings (passage_id, embedding)`, and joins it to the passages for the company. Both layouts were tried on the same database, with 10,000 passages for 20 companies, so 500 each, and the same vector index:

| Layout | Asked for | Got | Why |
| --- | --- | --- | --- |
| Embeddings in their own table, company on the passage | 5 nearest passages for one company | **3** | The vector index first picked its 40 nearest passages from every company (40 is its default, field guide [F4](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f4-embeddings-and-vectors-from-zero)). Only then did the join keep the asking company's, and 37 of the 40 were someone else's |
| Company and embedding on the same row | 5 nearest passages for one company | **5** | The database could use the company first, and search only that company's rows |

Both ran in a few milliseconds. The difference was not speed. It was the answer: the split layout returned fewer passages than asked, with no error, and could miss the one rule that answers the question. The search comes back short whenever the database runs the split layout through the vector index. A second run for this book, on Postgres 17.7 with pgvector 0.8.2, got 4 of 5 that way. When the database chose instead to read every row of both tables, all 5 came back. You do not choose which it does, and reading every row stops being fast as the tables grow. The rule: keep the column you filter by (the company) and the column you search by (the embedding) on the same row. That layout is what makes a correct search possible. It is not a promise on its own, so the question set ([19.16](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/measuring-retrieval/)) checks, on every build, that the right passages really come back. A join _after_ the search is fine: the lab joins each of the five results to `policy_documents` for its title, five lookups by key. Why the index behaves this way, and the settings for very large companies, are in field guide [F4](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f4-embeddings-and-vectors-from-zero).

![Image 2: Two searches compared, each asked for the five nearest passages of one company among twenty. A note gives the authors' test: 10,000 random vectors, 20 companies, and no index on the company in the split table. Left: embeddings in their own table. The vector index picks its forty nearest candidates from all companies, then a join keeps only the asking company's, and three come back. Right: the company and the embedding on the same row. The database narrows to the company's 500 rows first, then orders them by distance, and five come back. Below: the filter and the vector on the same row.](https://agentfactory.panaversity.org/_next/static/media/chapter-19-same-row.8eaa28d0.png?dpl=dpl_GHAA6DCCcmBLtXko7kCLBMw7FwBY)

_Figure 19.23. Split the vector from the company and the search can come back short. Keep them on one row._

### [When does the database use the vector index?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/retrieval-from-zero/#when-does-the-database-use-the-vector-index)

At Brightline's size, about a dozen passages per company, the database reads the company's rows through its key and orders them all by distance: an exact search that does not use the vector index at all. A company with many thousands of passages may make the database use the index. When it does, turn on pgvector's iterative index scan, which keeps searching until enough of the company's rows pass the filter (field guide [F4](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f4-embeddings-and-vectors-from-zero) shows the setting), and run the question set again to check.

You may hear that all this needs a **vector database**, a product that stores embeddings and finds the nearest ones quickly. This chapter adds none: pgvector gives Postgres the `vector` type, the distance operators and the index, so the passages sit beside the invoices, under one set of rules and one backup ([19.1](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/why-a-database-now/)).

### [Can a search reach another company's passages?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/retrieval-from-zero/#can-a-search-reach-another-companys-passages)

Retrieval is per company. The passages sit in the same database as the invoices, under the same policies, read in the same transaction. A Cedar Ridge question can only ever find Cedar Ridge's passages. The lab tests it: every passage in every Cedar Ridge answer comes from `data-cedar/policies/`.

**At work.** In [Lab 19](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/lab/), the passages table and its index arrive with the other tables in Task 2, the loader splits and embeds each company's policies in Task 4, with a stand-in test model that needs no account, and in Task 13 Claude Code embeds them again with the real model. The builder asks Luis's question. The top two passages are lines 5 and 6 of Cedar Ridge's purchasing policy. Then Ana asks the same question. Her answer cites Brightline's purchase order matching policy, line 5: "Every invoice must match a purchase order (PO) before it is paid." Same words, different companies, different rules, each cited.

**The operating rule:** split documents into passages you can cite, embed passages and questions with the same model, search by distance within one company, and keep the company and the vector on the same row.

![Image 3: A question and five passages on a map of meaning. The question, do we need a PO for a $400 repair, sits close to two passages from the purchasing policy: a purchase order is required above $500, and purchases of $500 or less such as a small truck repair may be paid without one. To the side, three passages further from the question: utilities, one blanket purchase order each January. Approvals, an invoice over $2,500 needs the general manager. Bank changes, confirmed by phone, never by email. A dashed circle around the two nearest, labeled the nearest passages, all from this company. A small note: the map really has 1,024 directions, not two.](https://agentfactory.panaversity.org/_next/static/media/chapter-19-meaning-map.5b59f597.png?dpl=dpl_GHAA6DCCcmBLtXko7kCLBMw7FwBY)

_Figure 19.24. Retrieval by meaning. The nearest passages are the candidates the answer may cite._

**Do this now.** Write one question people at your work really ask, using the short form they say aloud. Under it, write the rule as the policy words it. Count the words the two share.

**Next.**[19.14](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/embeddings-and-pgvector-in-depth/): what this search gets wrong, block by block.
