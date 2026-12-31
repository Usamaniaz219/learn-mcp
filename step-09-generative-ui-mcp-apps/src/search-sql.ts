// The fixed SQL and the numbers behind search by meaning. In a file of its own
// so that the exam (scripts/retrieval-eval.ts, which runs in Node) marks
// exactly the search the Worker runs (src/search.ts), not a copy of it.
import { EMBEDDING_MODEL, TEST_MODEL } from "./embed.ts";

// The lowest similarity that counts as an answer: 1 = same meaning, 0 =
// nothing in common. Each model spreads its scores differently, so each has
// its own. bge-m3's were measured on 26 December 2026 (npm run eval:retrieval
// extras):
//   policy   uncovered questions reached 0.41, the lowest right rule 0.63: the
//            middle is 0.52
//   product  things not in the catalog reached 0.55, the lowest right product
//            0.64: the middle is 0.6
// Few questions, so measure again when real ones come in.
export const THRESHOLDS: Record<string, { policy: number; product: number }> = {
  [EMBEDDING_MODEL]: { policy: 0.52, product: 0.6 },
  [TEST_MODEL]: { policy: 0.3, product: 0.3 },
};

// How many policy passages a search returns at most.
export const TOP_PASSAGES = 3;

// <=> is pgvector's cosine distance: 0 = same direction, so the nearest rows
// come first, and similarity is 1 minus the distance.
//   $1 org   $2 the question's numbers   $3 the model that made them   $4 how many
export const SEARCH_POLICY_SQL = `
  select d.title, p.document_id as document, p.line, p.content as text,
         1 - (p.embedding <=> $2::vector) as similarity
    from policy_passages p
    join policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
   where p.org_id = $1 and p.embedding_model = $3
   order by p.embedding <=> $2::vector
   limit $4`;

export const FIND_PRODUCTS_SQL = `
  select p.name, c.name as category, p.description, p.list_price::float8 as list_price,
         1 - (p.description_embedding <=> $2::vector) as similarity
    from products p
    join categories c on c.org_id = p.org_id and c.category_id = p.category_id
   where p.org_id = $1 and p.embedding_model = $3
   order by p.description_embedding <=> $2::vector
   limit $4`;

// Rows made by another model, which the searches above skip.
//   $1 org   $2 the model in use
export const OTHER_MODEL_SQL = {
  policy: "select 1 from policy_passages where org_id = $1 and embedding_model <> $2 limit 1",
  product: "select 1 from products where org_id = $1 and embedding_model <> $2 limit 1",
};

// Run before a search, for its transaction only. The vector index (migration
// 009) holds every company's rows, and row-level security drops the others
// AFTER the index has picked its 40 nearest. This makes the index keep reading
// until enough of the caller's own rows are found, in exact order.
export const KEEP_LOOKING_SQL = "select set_config('hnsw.iterative_scan', 'strict_order', true)";
