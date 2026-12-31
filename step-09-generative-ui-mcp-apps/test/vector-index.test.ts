// Migration 009's vector index holds every company's rules together. These
// tests make Postgres use it and check that a small company beside a big one
// still finds its own rules, and only its own.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { TEST_MODEL } from "../src/embed";
import { KEEP_LOOKING_SQL, SEARCH_POLICY_SQL } from "../src/search-sql";
import { asOwner } from "./owner-db";

const [SMALL, BIG] = ["org-index-small", "org-index-big"];
// The question points along the first number; each rule is turned away from it
// a little. All 100 of the big company's rules are nearer than the small one's.
const QUESTION = `[1${",0".repeat(1023)}]`;

beforeAll(() =>
  asOwner(async (db) => {
    for (const [org, count, turn] of [[SMALL, 3, 1], [BIG, 100, 0.001]] as const) {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [org]);
      await db.query("insert into policy_documents (org_id, document_id, title, updated_by) values ($1, 'rules', 'Rules', 'test')", [org]);
      await db.query(
        `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         select $1, 'rules', n, 'Rule ' || n, (array[1::real, ($3::float8 * n)::real] || array_fill(0::real, array[1022]))::vector, $4
           from generate_series(1, $2::int) n`,
        [org, count, turn, TEST_MODEL],
      );
      await db.query("commit");
    }
  }),
);

// Forbids the exact way, so that only the vector index is left.
const onlyTheIndex = async (db: Client) => {
  for (const way of ["enable_sort", "enable_seqscan", "enable_bitmapscan"]) await db.query(`set local ${way} = off`);
};
const search = (keepLooking: boolean) =>
  forTenant(env, { orgId: SMALL, tier: "shared", database: "HYPERDRIVE" }, async (db) => {
    await onlyTheIndex(db);
    if (keepLooking) await db.query(KEEP_LOOKING_SQL);
    const values = [SMALL, QUESTION, TEST_MODEL, 3];
    const plan = JSON.stringify((await db.query(`explain ${SEARCH_POLICY_SQL}`, values)).rows);
    expect(plan).toContain("policy_passages_embedding_hnsw");
    return (await db.query<{ line: number }>(SEARCH_POLICY_SQL, values)).rows.map((r) => r.line);
  });

it("a small company finds its own three rules, nearest first, behind 100 nearer rules of a neighbour", async () => {
  expect(await search(true)).toEqual([1, 2, 3]);
});

it("control: without iterative scans, the index alone would leave it with nothing", async () => {
  expect(await search(false)).toEqual([]);
});
