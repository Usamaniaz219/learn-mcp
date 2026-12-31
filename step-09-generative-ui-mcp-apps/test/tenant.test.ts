// The tenant module (src/tenant.ts): one verified context per request, checked
// against the database every time, plus the helpers that name things per company.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../src/reports";
import { tenantEnvelope, tenantKey, tenantObjectName } from "../src/tenant";
import { BASE, addMember, connect, decodePayload, refresh, signUpAndGetToken } from "./auth-helpers";
import { callTool, rpc } from "./mcp-client";

const claimsOf = (token: string) => decodePayload(token) as { sub: string; org: string };

// The HTTP status of a tools/list call, for requests refused before any tool runs.
const statusOf = async (token: string) =>
  (
    await exports.default!.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
        authorization: `Bearer ${token}`,
        host: "localhost:5173",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "tenant-test", version: "1.0.0" },
          },
        },
      }),
    })
  ).status;

const removeMember = (orgId: string, userId: string) =>
  env.AUTH_DB.prepare(`delete from "member" where "organizationId" = ? and "userId" = ?`).bind(orgId, userId).run();

describe("membership and role are checked on every request", () => {
  it("refuses a removed member's token on the very next call, though the token is still valid", async () => {
    const { accessToken, refreshToken } = await connect({ email: "gone@tenant.test", name: "Gone" });
    const { sub, org } = claimsOf(accessToken);
    expect(await statusOf(accessToken)).toBe(200);

    await removeMember(org, sub);
    expect(await statusOf(accessToken)).toBe(403);

    // And the app can't get a fresh token for that company either.
    const again = await refresh(refreshToken);
    expect(again.ok).toBe(false);
    expect(await again.text()).not.toContain("access_token");
  });

  it("gives a member who is still in the company a fresh token for the SAME company", async () => {
    const { accessToken, refreshToken } = await connect({ email: "stays@tenant.test", name: "Stays" });
    const again = await refresh(refreshToken);
    expect(again.status).toBe(200);
    const fresh = ((await again.json()) as { access_token: string }).access_token;
    expect(claimsOf(fresh).org).toBe(claimsOf(accessToken).org);
  });

  it("refuses an admin tool on the next call after an admin is demoted", async () => {
    const token = await signUpAndGetToken("demoted@tenant.test", "Demoted");
    const { sub, org } = claimsOf(token);
    expect((await callTool(token, "list_company_members", {})).result?.isError).toBeFalsy();

    await env.AUTH_DB.prepare(`update "member" set "role" = 'member' where "organizationId" = ? and "userId" = ?`).bind(org, sub).run();
    const reply = await callTool(token, "list_company_members", {});
    expect(reply.result?.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain("Forbidden (403)");
  });
});

describe("no tool takes a company or a user from its input", () => {
  let token = "";
  let otherOrg = "";
  beforeAll(async () => {
    token = await signUpAndGetToken("a@tenant.test", "A");
    otherOrg = claimsOf(await signUpAndGetToken("b@tenant.test", "B")).org;
  });

  it("no tool's input has a field that names a company or a user", async () => {
    const { tools } = (await rpc(token, "tools/list", {})).result as {
      tools: { name: string; inputSchema: { properties?: Record<string, unknown>; additionalProperties?: unknown } }[];
    };
    expect(tools.length).toBeGreaterThan(5);
    for (const tool of tools) {
      for (const field of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(field, `${tool.name}.${field}`).not.toMatch(/org|tenant|company|user_?id|tier/i);
      }
      // Nothing beyond the listed fields is accepted.
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });

  it("every tool refuses a call that names another company", async () => {
    const { tools } = (await rpc(token, "tools/list", {})).result as { tools: { name: string }[] };
    // Otherwise valid inputs, so the extra field is the only thing wrong.
    const valid: Record<string, Record<string, unknown>> = {
      describe_schema: {},
      answer_business_question: { question: "monthly_revenue" },
      compare_designs: { comparison: "customer_cities" },
      list_orders: {},
      get_sales_summary: { group_by: "month" },
      search_sales_policy: { question: "How much discount?" },
      add_policy_document: { document: "returns", text: "No returns." },
      find_products: { looking_for: "a cold bottle" },
      open_order_form: {},
      create_order: { customer_email: "x@y.test", items: [{ product_name: "Pen", quantity: 1 }] },
      list_company_members: {},
      list_my_companies: {},
      get_company_settings: {},
      update_company_settings: { currency: "PKR" },
      invite_member: { email: "x@y.test" },
      remove_member: { email: "x@y.test" },
    };
    for (const { name } of tools) {
      expect(valid[name], `add ${name} to this test`).toBeDefined();
      for (const field of ["org_id", "orgId", "user_id"]) {
        const reply = await callTool(token, name, { ...valid[name], [field]: otherOrg });
        expect(reply.error !== undefined || reply.result?.isError === true, `${name} accepted ${field}`).toBe(true);
        expect(JSON.stringify(reply), `${name} ${field}`).toMatch(new RegExp(field));
      }
    }
  });
});

describe("a user in two companies", () => {
  it("picks one each time they connect, and each token speaks for that company only", async () => {
    const first = await connect({ email: "two@tenant.test", name: "Two" });
    expect(first.pages).toEqual(["/sign-in", "/consent"]); // one company: no picker
    const own = claimsOf(first.accessToken);
    const bossToken = await signUpAndGetToken("boss@tenant.test", "Boss");
    const boss = claimsOf(bossToken);
    await addMember(boss.org, own.sub);

    const inBoss = await connect({ email: "two@tenant.test", company: boss.org });
    expect(inBoss.pages).toEqual(["/sign-in", "/choose-company", "/consent"]); // asked once, no loop
    expect(claimsOf(inBoss.accessToken)).toMatchObject({ sub: own.sub, org: boss.org });
    const inOwn = await connect({ email: "two@tenant.test", company: own.org });
    expect(claimsOf(inOwn.accessToken)).toMatchObject({ sub: own.sub, org: own.org });

    // The role follows the company: admin in their own, a member in the other.
    expect((await callTool(inOwn.accessToken, "list_company_members", {})).result?.isError).toBeFalsy();
    expect((await callTool(inBoss.accessToken, "list_company_members", {})).result?.isError).toBe(true);
    // The first token still speaks for the first company.
    expect((await callTool(first.accessToken, "list_company_members", {})).result?.isError).toBeFalsy();
  });

  it("can't pick a company they don't belong to", async () => {
    const own = claimsOf(await signUpAndGetToken("picky@tenant.test", "Picky"));
    const second = claimsOf(await signUpAndGetToken("second@tenant.test", "Second"));
    const stranger = claimsOf(await signUpAndGetToken("stranger@tenant.test", "Stranger"));
    await addMember(second.org, own.sub);
    await expect(connect({ email: "picky@tenant.test", company: stranger.org })).rejects.toThrow(/set-active answered 40[03]/);
  });
});

describe("tenant-scoped names", () => {
  const a = { orgId: "orgA", userId: "u1" };
  const b = { orgId: "orgB", userId: "u1" };

  it("tenantKey starts with the company, so two companies never share a key", () => {
    expect(tenantKey(a, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(b, "settings")).toBe("org:orgB:settings");
    expect(tenantKey(a, "report", "2026-11")).toBe("org:orgA:report:2026-11");
  });

  it("tenantKey can't be tricked into another company's key, or an empty one", () => {
    expect(tenantKey(a, "x:y")).not.toBe(tenantKey(a, "x", "y"));
    expect(tenantKey({ orgId: "orgA:settings" }, "x")).not.toBe(tenantKey(a, "settings", "x"));
    expect(() => tenantKey(a)).toThrow();
    expect(() => tenantKey(a, "")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
  });

  it("tenantObjectName differs per company and per user", () => {
    expect(tenantObjectName(a)).toBe("org:orgA:user:u1");
    expect(tenantObjectName(b)).not.toBe(tenantObjectName(a));
    expect(tenantObjectName({ orgId: "orgA", userId: "u2" })).not.toBe(tenantObjectName(a));
  });

  it("the envelope carries company, user and request, and never a role", () => {
    const context = { ...a, role: "admin", tier: "shared" } as const;
    expect(tenantEnvelope(context, "req-1")).toEqual({ orgId: "orgA", userId: "u1", requestId: "req-1" });
    expect(tenantEnvelope(context).requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a next-page cursor works only for the person and company it was made for", () => {
    const cursor = encodeCursor(a, { ordered_at: "2026-11-30", order_id: 1100 });
    expect(decodeCursor(a, cursor)).toEqual({ date: "2026-11-30", orderId: 1100 });
    expect(decodeCursor(b, cursor)).toBeNull(); // another company
    expect(decodeCursor({ ...a, userId: "u2" }, cursor)).toBeNull(); // a colleague
  });
});
