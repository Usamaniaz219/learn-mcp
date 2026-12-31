// `npm run embed` for a company, on the real test database with the test
// embedder: the rules and numbers land in the right company, a new version
// replaces the old one, and a wrong company id saves nothing.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import small from "../policies/small-shop/discounts.md?raw";
import retailer from "../policies/retailer/discounts.md?raw";
import { embedCompany } from "../scripts/embed-lib";
import { seedCompany } from "../scripts/seed-lib";
import { forTenant } from "../src/db";
import { TEST_MODEL, testEmbedder } from "../src/embed";
import { splitPolicy } from "../src/policies";
import { asOwner } from "./owner-db";

const [A, B] = ["org-embed-a", "org-embed-b"];
const doc = (text: string) => [{ id: "discounts", title: "Discounts", passages: splitPolicy(text) }];
const as = (orgId: string) => ({ orgId, tier: "shared", database: "HYPERDRIVE" }) as const;
// What the Worker sees when it acts for this company, with no filter at all.
const passages = (orgId: string) =>
  forTenant(env, as(orgId), async (db) => (await db.query("select org_id, line, content, embedding_model from policy_passages order by line")).rows);

async function wipe() {
  await asOwner(async (db) => {
    for (const org of [A, B]) {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [org]);
      for (const t of ["policy_passages", "policy_documents", "order_items", "orders", "products", "customers", "categories"]) {
        await db.query(`delete from ${t} where org_id = $1`, [org]);
      }
      await db.query("commit");
    }
  });
}
beforeAll(async () => {
  await wipe();
  await asOwner(async (db) => {
    await seedCompany(db, A);
    await seedCompany(db, B);
    await embedCompany(db, A, doc(small), testEmbedder);
    await embedCompany(db, B, doc(retailer), testEmbedder);
  });
});
afterAll(wipe);

describe("npm run embed", () => {
  it("saves each company's own rules, one row per rule, with the model's name", async () => {
    const [a, b] = [await passages(A), await passages(B)];
    expect(a.map((p) => p.line)).toEqual([1, 2, 3, 4, 5]);
    expect(a[0]).toEqual({ org_id: A, line: 1, content: "Sales staff may give a discount of up to 5% without asking anyone.", embedding_model: TEST_MODEL });
    expect(b[0]).toMatchObject({ org_id: B, content: expect.stringContaining("up to 15%") });
  });

  it("gives every product description its numbers", async () => {
    const n = await forTenant(env, as(A), async (db) =>
      (await db.query("select count(*)::int as n from products where embedding_model = $1 and vector_dims(description_embedding) = 1024", [TEST_MODEL])).rows[0].n,
    );
    expect(n).toBe(12);
  });

  it("a new version replaces the old one completely, and only in that company", async () => {
    const before = await passages(B);
    await asOwner((db) => embedCompany(db, A, doc("1. No discounts this month."), testEmbedder));
    expect((await passages(A)).map((p) => p.content)).toEqual(["No discounts this month."]);
    expect(await passages(B)).toEqual(before);
  });

  it("refuses a company that isn't in this database", async () => {
    await expect(asOwner((db) => embedCompany(db, "org-nowhere", doc(small), testEmbedder))).rejects.toThrow(/no products in this database, so nothing was saved/);
  });
});
