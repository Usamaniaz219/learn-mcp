https://learn-mcp-step-08.usama-niaz-mcp-219.workers.dev/mcp

# Step 08 notes: search by meaning

Step 7's sales server can now answer questions about a company's own policies and product descriptions. It cites the document and line, or says that the policies don't cover the question.

## How one search works

1. **The question becomes 1,024 numbers.** The model is `bge-m3` on Workers AI (`src/embed.ts`). The rules were turned into numbers by the same model. Numbers from two different models can't be compared.
2. **Postgres finds the three nearest rules** by cosine distance, `<=>` (`src/search-sql.ts`). This runs in step 6's transaction, with the company taken from the token.
3. **The threshold drops weak matches.** If nothing is left, the tool returns `abstained: true` and tells the model to say that the policies don't cover it.
4. **Every rule comes back with its document and line,** so a person can check the answer.

## New tools

| Tool | Who | What |
| --- | --- | --- |
| `search_sales_policy` | everyone | up to three rules with document, line and similarity, or abstains |
| `find_products` | everyone | products whose descriptions fit a need |
| `add_policy_document` | admin | adds a document, or replaces its whole old version |

## The search exam

`evals/retrieval.json` has 12 questions, six for each company: five that the policies answer and one that they don't. `npm run eval:retrieval` marks them. GitHub runs it after every push, with the test embedder, and it fails if either number drops.

Results with the real model, 26 December 2026:

- **Found in the top three:** 10 of 10
- **Abstentions:** 2 of 2
- **Policy threshold: 0.52.** Uncovered questions reached 0.41 and the lowest right rule scored 0.63, so this is the middle.
- **Product threshold: 0.60.** We started at 0.50, but "a phone charger" matched the Brass candle stand at 0.55. The lowest right product scored 0.64.

Twelve questions are few. The thresholds should be measured again with real customers' questions.

**Search by words was not added.** For three questions with made-up product codes, search by meaning already put the right product first each time. The catalog has no codes. If it gets many similar ones, we should measure again.

## The vector index

Migration 009 adds an HNSW index. Measured on a local Postgres:

| Rules in one company | Without the index | With the index |
| --- | --- | --- |
| 15 | 0.2 ms | not used: Postgres reads the 15 rules |
| 10,000 (random numbers) | 120 ms | 1.6 ms, but not always the exact top three |

- To see it: `npm run db:query -- db/queries/vector-explain.sql`.
- It starts to matter at thousands of rules in one company.
- The index holds all companies' rules together, and row-level security hides the others only after the index has picked its 40 nearest. A small company beside a very big one could get no results. So each search turns on `hnsw.iterative_scan`, which keeps looking until it finds enough of the company's own rules. `test/vector-index.test.ts` checks it.

## Cost for 1,000 rules (estimate)

| What | How much | Cost |
| --- | --- | --- |
| Storage | about 13 MB: 5.4 MB of rules, 7.8 MB of index | under $0.01 a month, or free within Neon's free plan |
| Making the numbers | about 40,000 tokens, 43 neurons | about $0.0005, once |

Workers AI gives 10,000 neurons a day for free.

## Keeping companies apart

- `policy_documents` and `policy_passages` have the company in every key and forced row-level security (migration 008).
- The company always comes from the token. No tool accepts a company ID.
- `test/tenancy/cross-tenant.test.ts` proves that one company's search never returns another company's rule, even when the company filter is removed from the query.

## Screenshots

The same question, asked on the live server by two companies:

- `claude.png`: Ali (small shop) may give 5%, from Discounts, line 1. The question about holidays is not covered.
- `chatgpt.png`: Sara (big retailer) may give 15%, from Discounts, line 1 of her own policies.
- `chatgpt-policy_not_covered.png`: Sara's question about holidays is not covered either.

## Practice

## Reflection
