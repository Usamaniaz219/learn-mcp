// search_sales_policy and find_products, called the way Claude calls them,
// with the test embedder: a citation for every rule, an honest "not covered",
// and never a rule from another company or another model.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import smallCredit from "../policies/small-shop/credit-terms.md?raw";
import smallDiscounts from "../policies/small-shop/discounts.md?raw";
import smallReturns from "../policies/small-shop/returns.md?raw";
import retailerDiscounts from "../policies/retailer/discounts.md?raw";
import { embedCompany } from "../scripts/embed-lib";
import { seedCompany } from "../scripts/seed-lib";
import { testEmbedder, type Embedder } from "../src/embed";
import { splitPolicy, titleFrom } from "../src/policies";
import { SearchUnavailable, searchPolicy } from "../src/search";
import type { TenantContext } from "../src/tenant";
import { decodePayload, signUpAndGetToken } from "./auth-helpers";
import { callTool, rpc } from "./mcp-client";
import { asOwner } from "./owner-db";

const documents = (texts: Record<string, string>) =>
  Object.entries(texts).map(([id, text]) => ({ id, title: titleFrom(id), passages: splitPolicy(text) }));
const small = documents({ "credit-terms": smallCredit, discounts: smallDiscounts, returns: smallReturns });

let ali = "";
let sara = "";
let newcomer = "";
const org = (token: string) => String(decodePayload(token).org);
const load = (token: string, docs: typeof small, embedder: Embedder = testEmbedder) =>
  asOwner(async (db) => {
    await seedCompany(db, org(token)).catch(() => {}); // already there
    await embedCompany(db, org(token), docs, embedder);
  });
const ask = async (token: string, question: string) => (await callTool(token, "search_sales_policy", { question })).result!;
const find = async (token: string, looking_for: string, limit = 3) => (await callTool(token, "find_products", { looking_for, limit })).result!;

beforeAll(async () => {
  ali = await signUpAndGetToken("ali@search-small.test", "Ali");
  sara = await signUpAndGetToken("sara@search-retailer.test", "Sara");
  newcomer = await signUpAndGetToken("new@search-empty.test", "Newcomer");
  await load(ali, small);
  await load(sara, documents({ discounts: retailerDiscounts }));
});

describe("search_sales_policy", () => {
  it("finds a rule by its meaning, with its document, line and similarity", async () => {
    const { structuredContent: found, content } = await ask(ali, "How much can I knock off without asking?");
    expect(found!.abstained).toBe(false);
    expect(found!.passages.length).toBeLessThanOrEqual(3);
    // Among the three, not always first: a search returns candidates, and the
    // model reads them (book 19.14).
    expect(found!.passages).toContainEqual({
      title: "Discounts",
      document: "discounts",
      line: 1,
      text: "Sales staff may give a discount of up to 5% without asking anyone.",
      similarity: expect.any(Number),
    });
    const scores = found!.passages.map((p: { similarity: number }) => p.similarity);
    expect(scores).toEqual([...scores].sort((a, b) => b - a)); // nearest first
    for (const s of scores) expect(s).toBeGreaterThanOrEqual(0.3);
    expect(content[0]!.text).toContain("Discounts, line 1");
  });

  it("gives each company its own rule for the same question", async () => {
    const question = "How much can I knock off without asking?";
    const [a, s] = [JSON.stringify(await ask(ali, question)), JSON.stringify(await ask(sara, question))];
    expect(a).toContain("up to 5%");
    expect(a).not.toContain("up to 15%");
    expect(s).toContain("up to 15%");
    expect(s).not.toContain("up to 5%");
  });

  it("abstains when nothing is close enough, and when the company has no policies", async () => {
    for (const [token, question] of [[ali, "What is the capital of France?"], [newcomer, "How much discount can I give?"]] as const) {
      const { structuredContent, content, isError } = await ask(token, question);
      expect(isError).toBeFalsy();
      expect(structuredContent).toMatchObject({ passages: [], abstained: true });
      expect(content[0]!.text).toMatch(/policies don't cover it/);
    }
  });

  it("refuses an empty question, a very long one and extra fields such as org_id", async () => {
    for (const input of [{ question: "  " }, { question: "x".repeat(501) }, { question: "Discounts?", org_id: org(sara) }]) {
      const reply = await callTool(ali, "search_sales_policy", input);
      expect(reply.error !== undefined || reply.result?.isError).toBe(true);
    }
  });
});

describe("find_products", () => {
  it("finds a product from a description of the need", async () => {
    const { structuredContent } = await find(ali, "something to keep water cold");
    expect(structuredContent!.products[0]).toMatchObject({ name: "Steel water bottle", category: "Kitchen", list_price: 1500 });
  });

  it("returns at most `limit` products, and abstains when the catalog has nothing like it", async () => {
    expect((await find(ali, "something for the table", 1)).structuredContent!.products.length).toBeLessThanOrEqual(1);
    expect((await find(ali, "a tractor engine")).structuredContent).toMatchObject({ products: [], abstained: true });
  });
});

describe("when the search can't work", () => {
  const as = (token: string) => ({ orgId: org(token), userId: "u", role: "member", tier: "shared", database: "HYPERDRIVE" }) as TenantContext;

  it("says so when the numbers were made by another model, instead of 'not covered'", async () => {
    const other = await signUpAndGetToken("old@search-model.test", "Old Model");
    await load(other, small, { ...testEmbedder, model: "an-older-model" });
    for (const reply of [await ask(other, "How much discount can I give?"), await find(other, "a cold bottle")]) {
      expect(reply.isError).toBe(true);
      expect(reply.content[0]!.text).toMatch(/run its embed command again/);
    }
  });

  it("gives a plain message when Workers AI fails, without the model's own error", async () => {
    const AI = { run: async () => { throw new Error("secret detail 3036"); } } as unknown as Env["AI"];
    const failure = await searchPolicy({ ...env, AI, EMBEDDINGS: "workers-ai" } as unknown as Env, as(ali), "Discounts?").catch((e: Error) => e);
    expect(failure).toBeInstanceOf(SearchUnavailable);
    expect((failure as Error).message).not.toMatch(/secret detail/);
  });
});

it("both tools are marked read-only, and tell the model to cite and to abstain", async () => {
  const { tools } = (await rpc(ali, "tools/list", {})).result as { tools: { name: string; description: string; annotations: object }[] };
  const [policy, products] = ["search_sales_policy", "find_products"].map((n) => tools.find((t) => t.name === n)!);
  for (const t of [policy!, products!]) expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  expect(policy!.description).toMatch(/cite the document and line/);
  expect(policy!.description).toMatch(/If abstained is true/);
});
