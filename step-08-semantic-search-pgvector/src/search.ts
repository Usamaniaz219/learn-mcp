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
import { embedderFor, toVector } from "./embed";
import { replaceDocument, splitPolicy, titleFrom } from "./policies";
import { FIND_PRODUCTS_SQL, KEEP_LOOKING_SQL, OTHER_MODEL_SQL, SEARCH_POLICY_SQL, THRESHOLDS, TOP_PASSAGES } from "./search-sql";
import type { TenantContext } from "./tenant";

type SearchEnv = DbEnv & Parameters<typeof embedderFor>[0];

// The model gave no numbers, or the saved ones can't be used. Nothing was done.
export class SearchUnavailable extends UserFacingError {}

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

// Texts into numbers, always before the database is opened, so no connection
// waits while the model works. The model's own error goes to the log only.
export async function numbersFor(env: SearchEnv, tenant: Pick<TenantContext, "orgId">, texts: string[]) {
  const embedder = embedderFor(env);
  try {
    return { model: embedder.model, vectors: await embedder.embed(texts) };
  } catch (err) {
    console.error("embedding failed", { org: tenant.orgId, reason: (err as Error).message });
    throw new SearchUnavailable("The search model didn't answer, so nothing was done. Try again in a few seconds.");
  }
}

async function search<Match extends { similarity: number }>(
  env: SearchEnv,
  tenant: TenantContext,
  kind: "policy" | "product",
  sql: string,
  question: string,
  limit: number,
): Promise<Match[]> {
  const { model, vectors } = await numbersFor(env, tenant, [question]);
  const rows = await forTenant(env, tenant, async (db) => {
    await db.query(KEEP_LOOKING_SQL);
    const found = (await db.query<Match>(sql, [tenant.orgId, toVector(vectors[0]!), model, limit])).rows;
    // Nothing at all may mean that the rows were made by another model.
    // Saying "not covered" then would be wrong, so say what is really the matter.
    if (found.length === 0 && (await db.query(OTHER_MODEL_SQL[kind], [tenant.orgId, model])).rowCount) {
      throw new SearchUnavailable("The search needs an update before it can answer: Stockroom must run its embed command again for this company.");
    }
    return found;
  });
  const threshold = THRESHOLDS[model]![kind];
  return rows.filter((r) => r.similarity >= threshold).map((r) => ({ ...r, similarity: Math.round(r.similarity * 1000) / 1000 }));
}

export const searchPolicy = (env: SearchEnv, tenant: TenantContext, question: string) =>
  search<PolicyMatch>(env, tenant, "policy", SEARCH_POLICY_SQL, question, TOP_PASSAGES);

export const findProducts = (env: SearchEnv, tenant: TenantContext, description: string, limit: number) =>
  search<ProductMatch>(env, tenant, "product", FIND_PRODUCTS_SQL, description, limit);

// Adds a policy document, or replaces its previous version. The caller must
// already have checked that this user is an admin. A PolicyProblem (too large,
// no rules) is thrown before the model or the database is used.
export async function savePolicy(env: SearchEnv, tenant: TenantContext, input: { document: string; title?: string; text: string }) {
  const document = { id: input.document, title: input.title ?? titleFrom(input.document), passages: splitPolicy(input.text) };
  const embeddings = await numbersFor(env, tenant, document.passages.map((p) => p.content));
  const oldRules = await forTenant(env, tenant, (db) => replaceDocument(db, tenant.orgId, document, embeddings, tenant.userId));
  return { document: document.id, title: document.title, rules: document.passages.length, replaced: oldRules > 0, old_rules: oldRules };
}
