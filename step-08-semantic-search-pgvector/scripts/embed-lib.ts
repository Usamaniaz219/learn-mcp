// Loads one company's policies and makes the numbers for its policies and its
// product descriptions. Used by scripts/embed.ts and by the tests.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";
import { EMBEDDING_MODEL, makeEmbedder, toVector, type Embedder } from "../src/embed.ts";
import { replaceDocument, splitPolicy, titleFrom, type PolicyDocument } from "../src/policies.ts";

// Every .md file in a folder: discounts.md becomes the document "discounts".
export async function readPolicies(dir: string): Promise<PolicyDocument[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  if (files.length === 0) throw new Error(`No .md files in ${dir}.`);
  return Promise.all(
    files.map(async (file) => {
      const id = file.slice(0, -3);
      return { id, title: titleFrom(id), passages: splitPolicy(await readFile(join(dir, file), "utf8")) };
    }),
  );
}

// bge-m3 from your own computer. The Worker has its AI binding; a script asks
// Cloudflare's web address instead, which needs an API token.
export function remoteEmbedder(accountId: string, token: string): Embedder {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${EMBEDDING_MODEL}`;
  return makeEmbedder(EMBEDDING_MODEL, async (texts) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: texts }),
      signal: AbortSignal.timeout(30_000),
    });
    const reply = (await res.json().catch(() => ({}))) as { result?: { data?: unknown }; errors?: { message?: string }[] };
    if (!res.ok) {
      // Cloudflare's own words, never the token.
      const why = reply.errors?.map((e) => e.message).join("; ") || "no reason given";
      throw new Error(`Workers AI refused the request (${res.status}): ${why}. Check WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .dev.vars.`);
    }
    return reply.result?.data;
  });
}

// One transaction with the company set, as the Worker's forTenant() does.
async function asCompany<T>(db: pg.Client, orgId: string, work: () => Promise<T>): Promise<T> {
  await db.query("begin");
  try {
    await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work();
    await db.query("commit");
    return result;
  } catch (err) {
    await db.query("rollback");
    throw err;
  }
}

export async function embedCompany(db: pg.Client, orgId: string, documents: PolicyDocument[], embedder: Embedder) {
  // A wrong id, or the right id in the wrong database, stops here: a company
  // that belongs in this database already has products in it.
  const products = await asCompany(db, orgId, async () =>
    (await db.query<{ product_id: number; description: string | null }>("select product_id, description from products where org_id = $1 order by product_id", [orgId])).rows,
  );
  if (products.length === 0) throw new Error(`Company ${orgId} has no products in this database, so nothing was saved. Check the id and the database.`);
  const described = products.filter((p): p is { product_id: number; description: string } => p.description !== null);

  // All the numbers first, and only then the database: the model can take
  // seconds, and no transaction should stay open while we wait for it.
  const passageVectors = await embedder.embed(documents.flatMap((d) => d.passages.map((p) => p.content)));
  const productVectors = await embedder.embed(described.map((p) => p.description));

  return asCompany(db, orgId, async () => {
    let next = 0;
    for (const document of documents) {
      const vectors = passageVectors.slice(next, (next += document.passages.length));
      await replaceDocument(db, orgId, document, { model: embedder.model, vectors }, "npm run embed");
    }
    // Only if the description is still the one the numbers were made from.
    const saved = await db.query(
      `update products p set description_embedding = v.embedding::vector, embedding_model = $5
         from unnest($2::int[], $3::text[], $4::text[]) as v (product_id, description, embedding)
        where p.org_id = $1 and p.product_id = v.product_id and p.description = v.description`,
      [orgId, described.map((p) => p.product_id), described.map((p) => p.description), productVectors.map(toVector), embedder.model],
    );
    return { documents: documents.length, passages: passageVectors.length, products: saved.rowCount ?? 0 };
  });
}
