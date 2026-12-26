// SEARCH BY MEANING (step 8, book lessons 19.13 to 19.15): the policy rules
// and the products nearest to a question, for one company only.
//
//   1. the question becomes 1,024 numbers, made by the same model as the rows
//   2. inside forTenant (src/db.ts), so with the company set and row-level
//      security on, Postgres sorts that company's rows by distance
//   3. rows below the threshold are dropped. If none is left, the search
//      ABSTAINS: there is always a nearest row, even when nothing fits, and
//      handing that one over invites a confident wrong answer.
import { UserFacingError, forTenant, type DbEnv } from "./db";
import { EMBEDDING_MODEL, TEST_MODEL, embedderFor, toVector } from "./embed";
import type { TenantContext } from "./tenant";

type SearchEnv = DbEnv & Parameters<typeof embedderFor>[0];

// The lowest similarity that counts as an answer: 1 = same meaning, 0 =
// nothing in common. Each model spreads its scores differently, so each has
// its own. The question set (evals/retrieval.json) is what tunes these.
export const THRESHOLDS: Record<string, { policy: number; product: number }> = {
  [EMBEDDING_MODEL]: { policy: 0.5, product: 0.5 },
  [TEST_MODEL]: { policy: 0.3, product: 0.3 },
};

// How many policy passages a search returns at most.
export const TOP_PASSAGES = 3;

// The question's numbers could not be made. Nothing was searched.
export class SearchUnavailable extends UserFacingError {}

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

export interface PolicyMatch {
  title: string;
  document: string;
  line: number;
  text: string;
  similarity: number;
}

export interface ProductMatch {
  name: string;
  category: string;
  description: string;
  list_price: number;
  similarity: number;
}

async function search<Match extends { similarity: number }>(
  env: SearchEnv,
  tenant: TenantContext,
  kind: "policy" | "product",
  sql: string,
  question: string,
  limit: number,
): Promise<Match[]> {
  const embedder = embedderFor(env);
  // Before the database: no connection waits while the model works.
  const [numbers] = await embedder.embed([question]).catch((err: Error) => {
    console.error("embedding failed", { org: tenant.orgId, reason: err.message });
    throw new SearchUnavailable("The search model didn't answer, so nothing was searched. Try again in a few seconds.");
  });
  const rows = await forTenant(env, tenant, async (db) => {
    const found = (await db.query<Match>(sql, [tenant.orgId, toVector(numbers!), embedder.model, limit])).rows;
    // Nothing at all may mean that the rows were made by another model.
    // Saying "not covered" then would be wrong, so say what is really the matter.
    if (found.length === 0 && (await db.query(OTHER_MODEL_SQL[kind], [tenant.orgId, embedder.model])).rowCount) {
      throw new SearchUnavailable("The search needs an update before it can answer: Stockroom must run its embed command again for this company.");
    }
    return found;
  });
  const threshold = THRESHOLDS[embedder.model]![kind];
  return rows.filter((r) => r.similarity >= threshold).map((r) => ({ ...r, similarity: Math.round(r.similarity * 1000) / 1000 }));
}

export const searchPolicy = (env: SearchEnv, tenant: TenantContext, question: string) =>
  search<PolicyMatch>(env, tenant, "policy", SEARCH_POLICY_SQL, question, TOP_PASSAGES);

export const findProducts = (env: SearchEnv, tenant: TenantContext, description: string, limit: number) =>
  search<ProductMatch>(env, tenant, "product", FIND_PRODUCTS_SQL, description, limit);
