// THE SEARCH'S EXAM (step 8, book lesson 19.16): fixed questions with known
// answers, asked again after every change, so a change that makes the search
// worse is noticed before a user sees it.
//
// It uses the very same SQL, threshold and embedder code as the Worker. All it
// writes happens in one transaction that is ALWAYS rolled back, so the
// database is left exactly as it was.
import type pg from "pg";
import { toVector, type Embedder } from "../src/embed.ts";
import { replaceDocument, type PolicyDocument } from "../src/policies.ts";
import { FIND_PRODUCTS_SQL, KEEP_LOOKING_SQL, SEARCH_POLICY_SQL, THRESHOLDS, TOP_PASSAGES } from "../src/search-sql.ts";
import { DEMO_ORG } from "./seed-lib.ts";

export interface Question {
  company: string; // a folder in policies/
  question: string;
  expect: { document: string; line: number } | "abstain";
}
interface Hit {
  document: string;
  line: number;
  similarity: number;
}
export interface Answer extends Question {
  // The three nearest rules, before the threshold drops any.
  nearest: Hit[];
}

const setCompany = (db: pg.Client, org: string) => db.query("select set_config('app.tenant_id', $1, true)", [org]);

async function thenUndo<T>(db: pg.Client, work: () => Promise<T>): Promise<T> {
  await db.query("begin");
  try {
    await db.query(KEEP_LOOKING_SQL);
    return await work();
  } finally {
    await db.query("rollback");
  }
}

// Loads every company's policies side by side, then asks each question as its
// own company.
export async function askQuestions(
  db: pg.Client,
  embedder: Embedder,
  policies: Record<string, PolicyDocument[]>,
  questions: Question[],
): Promise<Answer[]> {
  const loaded: { org: string; document: PolicyDocument; vectors: number[][] }[] = [];
  for (const [company, documents] of Object.entries(policies)) {
    for (const document of documents) {
      loaded.push({ org: `eval-${company}`, document, vectors: await embedder.embed(document.passages.map((p) => p.content)) });
    }
  }
  const numbers = await embedder.embed(questions.map((q) => q.question));

  return thenUndo(db, async () => {
    for (const { org, document, vectors } of loaded) {
      await setCompany(db, org);
      await replaceDocument(db, org, document, { model: embedder.model, vectors }, "eval");
    }
    const answers: Answer[] = [];
    for (const [i, q] of questions.entries()) {
      const org = `eval-${q.company}`;
      await setCompany(db, org);
      const { rows } = await db.query<Hit>(SEARCH_POLICY_SQL, [org, toVector(numbers[i]!), embedder.model, TOP_PASSAGES]);
      answers.push({ ...q, nearest: rows });
    }
    return answers;
  });
}

// Right = the expected rule is in the top three AND above the threshold, or,
// for a question the policies don't cover, nothing is above it.
export function isRight({ expect, nearest }: Answer, threshold: number): boolean {
  const returned = nearest.filter((h) => h.similarity >= threshold);
  if (expect === "abstain") return returned.length === 0;
  return returned.some((h) => h.document === expect.document && h.line === expect.line);
}

export function score(answers: Answer[], threshold: number) {
  const right = (covered: boolean) => {
    const group = answers.filter((a) => (a.expect !== "abstain") === covered);
    return { right: group.filter((a) => isRight(a, threshold)).length, of: group.length };
  };
  return { found: right(true), abstained: right(false) };
}

// Where the threshold can sit: it must be below every expected rule's score,
// and above the best score of every question that isn't covered.
export function thresholdRoom(answers: Answer[]) {
  const expected = answers.flatMap((a) =>
    a.expect === "abstain" ? [] : [a.nearest.find((h) => h.document === (a.expect as Hit).document && h.line === (a.expect as Hit).line)?.similarity ?? 0],
  );
  const uncovered = answers.filter((a) => a.expect === "abstain").map((a) => a.nearest[0]?.similarity ?? 0);
  return { above: Math.max(...uncovered), below: Math.min(...expected) };
}

// ---- Products ------------------------------------------------------------------

// Asks for products of the demo company and lists the three nearest for each.
// `describe` may change the descriptions first; that is undone like the rest.
export async function askProducts(db: pg.Client, embedder: Embedder, needs: string[], describe = (_name: string, text: string) => text) {
  const products = await thenUndo(db, async () => {
    await setCompany(db, DEMO_ORG);
    return (await db.query<{ product_id: number; name: string; description: string }>(
      "select product_id, name, description from products where org_id = $1 and description is not null order by product_id",
      [DEMO_ORG],
    )).rows.map((p) => ({ ...p, description: describe(p.name, p.description) }));
  });
  const vectors = await embedder.embed(products.map((p) => p.description));
  const numbers = await embedder.embed(needs);

  return thenUndo(db, async () => {
    await setCompany(db, DEMO_ORG);
    await db.query(
      `update products p set description = v.description, description_embedding = v.embedding::vector, embedding_model = $5
         from unnest($2::int[], $3::text[], $4::text[]) as v (product_id, description, embedding)
        where p.org_id = $1 and p.product_id = v.product_id`,
      [DEMO_ORG, products.map((p) => p.product_id), products.map((p) => p.description), vectors.map(toVector), embedder.model],
    );
    const results = [];
    for (const [i, need] of needs.entries()) {
      const byMeaning = (await db.query<{ name: string; similarity: number }>(FIND_PRODUCTS_SQL, [DEMO_ORG, toVector(numbers[i]!), embedder.model, products.length])).rows;
      const byWords = (await db.query<{ name: string }>(WORDS_SQL, [DEMO_ORG, need])).rows;
      results.push({ need, byMeaning, byWords });
    }
    return results;
  });
}

// Search by words: rows holding any word of the question, most matches first.
//   $1 org   $2 the question
const WORDS_SQL = `
  select p.name
    from products p,
         (select replace(plainto_tsquery('english', $2)::text, '&', '|')::tsquery as q) as asked
   where p.org_id = $1 and to_tsvector('english', p.description) @@ q
   order by ts_rank(to_tsvector('english', p.description), q) desc, p.product_id`;

// The two lists merged (reciprocal rank fusion, book 19.14): each list gives a
// row 1 / (60 + its place), and the points are added up.
export function merge(...lists: { name: string }[][]): string[] {
  const points = new Map<string, number>();
  for (const list of lists) list.forEach(({ name }, i) => points.set(name, (points.get(name) ?? 0) + 1 / (60 + i + 1)));
  return [...points].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

export const thresholdsOf = (embedder: Embedder) => THRESHOLDS[embedder.model]!;
