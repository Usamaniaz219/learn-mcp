// Migration 008: the policy tables and the vector columns. These tests ask
// Postgres itself what it accepts and refuses. Everything is rolled back.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { DEMO_ORG } from "../scripts/seed-lib";
import { asOwner, asRetailerOwner } from "./owner-db";

const ORG = "org-policy-schema";
const vector = (n: number) => `array_fill(1::real, array[${n}])::vector`;

// Runs `work` as the Worker's role with a company set, then undoes it all.
const asApp = <T>(org: string, work: (db: Client) => Promise<T>) =>
  withDb(env, "HYPERDRIVE", async (db) => {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [org]);
      return await work(db);
    } finally {
      await db.query("rollback");
    }
  });

const addDocument = (db: Client, id = "returns") =>
  db.query("insert into policy_documents (org_id, document_id, title, updated_by) values ($1, $2, 'Returns', 'test')", [ORG, id]);
const addPassage = (db: Client, embedding: string, line = 1, org = ORG) =>
  db.query(
    `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     values ($1, 'returns', $2, 'Opened items can be returned.', ${embedding}, 'test')`,
    [org, line],
  );

describe("policy documents and passages", () => {
  it("the server can save a document with its passages, and swap the passages for new ones", async () => {
    const lines = await asApp(ORG, async (db) => {
      await addDocument(db);
      await addPassage(db, vector(1024), 1);
      await addPassage(db, vector(1024), 2);
      await db.query("delete from policy_passages where org_id = $1 and document_id = 'returns'", [ORG]);
      await addPassage(db, vector(1024), 3);
      return (await db.query("select line from policy_passages where org_id = $1", [ORG])).rows;
    });
    expect(lines).toEqual([{ line: 3 }]);
  });

  it("refuses a list that isn't exactly 1,024 numbers long", async () => {
    await expect(asApp(ORG, async (db) => { await addDocument(db); await addPassage(db, vector(768)); })).rejects.toThrow(/expected 1024 dimensions, not 768/);
  });

  it("refuses the same line twice, a passage with no document, and an untidy document name", async () => {
    await expect(asApp(ORG, async (db) => { await addDocument(db); await addPassage(db, vector(1024)); await addPassage(db, vector(1024)); })).rejects.toThrow(/duplicate key/);
    await expect(asApp(ORG, (db) => addPassage(db, vector(1024)))).rejects.toThrow(/foreign key/);
    await expect(asApp(ORG, (db) => addDocument(db, "../Returns Policy"))).rejects.toThrow(/check constraint/);
  });

  it("the server can't delete a document or edit a passage in place: it has no right to", async () => {
    await expect(asApp(ORG, (db) => db.query("delete from policy_documents where org_id = $1", [ORG]))).rejects.toThrow(/permission denied/);
    await expect(asApp(ORG, (db) => db.query("update policy_passages set content = 'x' where org_id = $1", [ORG]))).rejects.toThrow(/permission denied/);
  });
});

describe("product descriptions", () => {
  it("every sample product has one, in both tenant databases, and no embedding yet", async () => {
    for (const owner of [asOwner, asRetailerOwner]) {
      const rows = await owner(async (db) => {
        await db.query("begin");
        await db.query("select set_config('app.tenant_id', $1, true)", [DEMO_ORG]);
        const r = await db.query("select description, description_embedding, embedding_model from products where org_id = $1", [DEMO_ORG]);
        await db.query("rollback");
        return r.rows;
      });
      expect(rows).toHaveLength(12);
      for (const r of rows) {
        expect(r.description).toMatch(/^A .+\.$/);
        expect(r).toMatchObject({ description_embedding: null, embedding_model: null });
      }
    }
  });

  it("refuses an embedding without the name of the model that made it", async () => {
    await expect(asApp(DEMO_ORG, (db) => db.query(`update products set description_embedding = ${vector(1024)} where org_id = $1`, [DEMO_ORG]))).rejects.toThrow(
      /products_embedding_complete/,
    );
  });
});
