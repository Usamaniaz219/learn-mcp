-- Step 8, prompt 8: indexes for search by meaning.
--
-- Without one, a search reads every rule of the company and sorts them by
-- distance: always exact, and fast for a few thousand rules. An HNSW index
-- links near neighbours to each other, so a search follows the links and reads
-- only a small part of the table. It is worth it for big companies only, and
-- it is approximate: now and then it misses a true neighbour.
--
-- Postgres chooses for each search. At today's size it keeps reading the
-- company's few rules, and never opens these indexes (NOTES.md shows the
-- EXPLAIN, db/queries/vector-explain.sql repeats it).
--
-- The index holds every company's vectors together. Row-level security still
-- hides other companies' rows, but it does so AFTER the index has picked its 40
-- nearest, so a small company could be left with nothing. src/search.ts
-- therefore turns on iterative scans: keep reading until enough of the
-- caller's own rows are found.
create index policy_passages_embedding_hnsw on policy_passages using hnsw (embedding vector_cosine_ops);
create index products_description_embedding_hnsw on products using hnsw (description_embedding vector_cosine_ops);
