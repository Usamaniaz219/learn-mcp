// add_policy_document: an admin adds or replaces a document from the chat, and
// the search finds it straight away. Members, oversized documents and failures
// change nothing.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { MAX_DOCUMENT_LENGTH, MAX_PASSAGES } from "../src/policies";
import { SearchUnavailable, savePolicy } from "../src/search";
import type { TenantContext } from "../src/tenant";
import { addMember, connect, decodePayload, signUpAndGetToken } from "./auth-helpers";
import { callTool, rpc } from "./mcp-client";

let admin = "";
let member = "";
let tenant: TenantContext;

const add = async (token: string, input: Record<string, unknown>) => (await callTool(token, "add_policy_document", input)).result!;
// Every rule the company has, straight from the database.
const rules = () =>
  forTenant(env, tenant, async (db) =>
    (await db.query<{ rule: string }>("select document_id || ' ' || line || ': ' || content as rule from policy_passages where org_id = $1 order by document_id, line", [tenant.orgId])).rows.map((r) => r.rule),
  );

beforeAll(async () => {
  admin = await signUpAndGetToken("admin@add-policy.test", "Admin");
  const { org, sub } = decodePayload(admin) as { org: string; sub: string };
  tenant = { orgId: org, userId: sub, role: "admin", tier: "shared", database: "HYPERDRIVE" };
  // A second person, who joins the admin's company as a member.
  const own = await signUpAndGetToken("member@add-policy.test", "Member");
  await addMember(org, String(decodePayload(own).sub), "member");
  member = (await connect({ email: "member@add-policy.test", company: org })).accessToken;
  expect(decodePayload(member).org).toBe(org);
});

describe("an admin", () => {
  it("adds a document, one rule per line, and the search finds and cites it straight away", async () => {
    const reply = await add(admin, { document: "delivery-times", text: "# Delivery\n\n1. Orders leave the warehouse within 2 days.\n2. Broken parcels are replaced for free." });
    expect(reply.structuredContent).toEqual({ document: "delivery-times", title: "Delivery times", rules: 2, replaced: false, old_rules: 0 });
    expect(await rules()).toEqual(["delivery-times 3: Orders leave the warehouse within 2 days.", "delivery-times 4: Broken parcels are replaced for free."]);

    const found = await callTool(member, "search_sales_policy", { question: "What if parcels arrive damaged?" });
    expect(found.result!.structuredContent!.passages[0]).toMatchObject({ title: "Delivery times", line: 4 });
  });

  it("replaces the whole old version, and records who did it", async () => {
    const reply = await add(admin, { document: "delivery-times", title: "Delivery", text: "Orders leave within 5 days." });
    expect(reply.structuredContent).toEqual({ document: "delivery-times", title: "Delivery", rules: 1, replaced: true, old_rules: 2 });
    expect(await rules()).toEqual(["delivery-times 1: Orders leave within 5 days."]);
    const row = await forTenant(env, tenant, async (db) => (await db.query("select title, updated_by from policy_documents where org_id = $1", [tenant.orgId])).rows);
    expect(row).toEqual([{ title: "Delivery", updated_by: tenant.userId }]);
  });

  it("two saves of one document at the same time: one whole version wins, never a mix", async () => {
    const version = (v: string) => Array.from({ length: 5 }, (_, i) => `Version ${v} rule ${i + 1}.`).join("\n");
    const replies = await Promise.all(["A", "B"].map((v) => add(admin, { document: "race", text: version(v) })));
    for (const r of replies) expect(r.isError).toBeFalsy();
    const saved = (await rules()).filter((r) => r.startsWith("race"));
    expect(saved).toHaveLength(5);
    expect(new Set(saved.map((r) => /Version (.)/.exec(r)![1])).size).toBe(1);
  });
});

describe("what is refused, with nothing changed", () => {
  it("a member", async () => {
    const before = await rules();
    const reply = await add(member, { document: "delivery-times", text: "Members make the rules." });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toMatch(/Forbidden \(403\): only company admins can add policy documents/);
    expect(await rules()).toEqual(before);
  });

  it.each([
    ["a document that is too large", "A rule.\n".repeat(MAX_DOCUMENT_LENGTH / 8 + 1), /too large: 20008 characters, and the limit is 20000/],
    ["too many rules", "A rule.\n".repeat(MAX_PASSAGES + 1), /101 rules, and the limit is 100/],
    ["a rule that is too long", `Short.\n${"x".repeat(1001)}`, /Line 2 is longer than 1000/],
    ["a document with no rules", "# Returns\n\n", /has no rules/],
  ])("%s, with a clear reason", async (_name, text, reason) => {
    const before = await rules();
    const reply = await add(admin, { document: "delivery-times", text });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toMatch(reason);
    expect(reply.content[0]!.text).toMatch(/Nothing was saved/);
    expect(await rules()).toEqual(before);
  });

  it("an untidy document name", async () => {
    for (const document of ["Credit Terms", "../returns", "a--b", ""]) {
      const reply = await callTool(admin, "add_policy_document", { document, text: "A rule." });
      expect(reply.error !== undefined || reply.result?.isError, document).toBe(true);
    }
  });

  it("anything, when the model fails: the old version stays", async () => {
    const before = await rules();
    const AI = { run: async () => { throw new Error("model down"); } } as unknown as Env["AI"];
    const failing = { ...env, AI, EMBEDDINGS: "workers-ai" } as unknown as Env;
    await expect(savePolicy(failing, tenant, { document: "delivery-times", text: "New rule." })).rejects.toThrow(SearchUnavailable);
    expect(await rules()).toEqual(before);
  });
});

it("the tool is marked as one that writes and replaces", async () => {
  const { tools } = (await rpc(admin, "tools/list", {})).result as { tools: { name: string; annotations: object }[] };
  expect(tools.find((t) => t.name === "add_policy_document")!.annotations).toEqual({
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
});
