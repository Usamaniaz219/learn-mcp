-- Does a search by meaning use the vector index (migration 009)? Run:
--   npm run db:query -- db/queries/vector-explain.sql
--
-- EXPLAIN shows HOW Postgres runs a query. Look at the "Scan" lines:
--   Seq Scan or policy_passages_pkey = read the rules, then sort them (exact)
--   policy_passages_embedding_hnsw   = follow the vector index (approximate)

-- How many rules does each company have here?
select org_id, count(*)::int as rules from policy_passages group by org_id order by org_id;

-- The question's numbers. One of the shop's own rules plays the question, so
-- this file needs no model.
create temporary table question on commit drop as
select embedding from policy_passages where org_id = 'demo-company' order by document_id, line limit 1;

analyze policy_passages;

-- 1. What Postgres chooses by itself. Predict: with 15 rules, which scan?
explain (analyze, costs off, timing off)
select document_id, line from policy_passages
where org_id = 'demo-company'
order by embedding <=> (select embedding from question) limit 3;

-- 2. Now forbid sorting, so that it has to follow the vector index.
set local enable_sort = off;
set local enable_seqscan = off;
set local enable_bitmapscan = off;
set local hnsw.iterative_scan = 'strict_order';
explain (analyze, costs off, timing off)
select document_id, line from policy_passages
where org_id = 'demo-company'
order by embedding <=> (select embedding from question) limit 3;

-- How much space do the rules and their vector index take?
select pg_size_pretty(pg_table_size('policy_passages')) as rules,
       pg_size_pretty(pg_relation_size('policy_passages_embedding_hnsw')) as vector_index;
