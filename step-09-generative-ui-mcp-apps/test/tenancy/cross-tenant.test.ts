// THE CROSS-TENANT SUITE (step 7, prompt 7): act as one company and try every
// way to reach another. A test passes only when the break-in FAILS.
//
// Three directions are tried, because the walls differ:
//   small -> neighbour   same database: row-level security is the wall
//   small -> retailer    another database: the router is the wall
//   retailer -> small    and back again
//
// Some tests have a "control": the same attack with the wall taken away,
// which must succeed. Without it, "nothing leaked" could just mean that the
// attack was badly made. Results are recorded in step 7's TENANCY.md, section 7.
import { env, exports } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { LIST_ORDERS_SQL, SUMMARIES, SUMMARY_GROUPS, SUMMARY_TOTAL_SQL, encodeCursor } from "../../src/reports";
import { testEmbedder, toVector } from "../../src/embed";
import { FIND_PRODUCTS_SQL, SEARCH_POLICY_SQL } from "../../src/search-sql";
import { COMPARISONS, COMPARISON_NAMES, QUESTIONS, QUESTION_NAMES, bind } from "../../src/sales";
import { BASE, addMember, browser, connect, decodePayload, refresh, signUpAndGetToken } from "../auth-helpers";
import { WIDGETS } from "../../src/widgets";
import { callTool, rpc } from "../mcp-client";
import { belongings, makeCompanies, type Company } from "./companies";

type Name = "small" | "neighbour" | "retailer";
let companies: Record<Name, Company>;
let before: Record<Name, Awaited<ReturnType<typeof belongings>>>;

beforeAll(async () => {
  companies = await makeCompanies();
  before = {
    small: await belongings(companies.small),
    neighbour: await belongings(companies.neighbour),
    retailer: await belongings(companies.retailer),
  };
}, 300_000);

const DIRECTIONS: [Name, Name][] = [
  ["small", "neighbour"],
  ["small", "retailer"],
  ["retailer", "small"],
];

const TABLES = ["categories", "customers", "products", "orders", "order_items", "company_settings", "policy_documents", "policy_passages"];
type Reply = Awaited<ReturnType<typeof callTool>>;
const refused = (r: Reply) => r.error !== undefined || r.result?.isError === true;
const message = (r: Reply) => r.result?.content[0]?.text ?? r.error?.message ?? "";

// For each tool: the calls an attacker would try, knowing the victim's secrets.
// A new tool must be added here, or the first test below fails.
const ATTACKS: Record<string, (victim: Company, attacker: Company) => Record<string, unknown>[]> = {
  describe_schema: () => [{}],
  answer_business_question: () => QUESTION_NAMES.map((question) => ({ question, limit: 20 })),
  compare_designs: () => COMPARISON_NAMES.map((comparison) => ({ comparison })),
  get_sales_summary: () => SUMMARY_GROUPS.map((group_by) => ({ group_by, top: 24 })),
  list_orders: (victim, attacker) => [
    { limit: 50 },
    { customer_email: victim.customerEmail },
    { product_name: victim.product },
    // The victim's own next-page cursor, starting just above its secret order.
    { cursor: encodeCursor(victim, { ordered_at: "2026-12-01", order_id: victim.orderId + 1 }) },
    // A cursor in the attacker's name, guessing the victim's order number.
    { cursor: encodeCursor(attacker, { ordered_at: "2026-12-01", order_id: victim.orderId + 1 }) },
  ],
  // The victim's own words, so its rule and product are the closest ones anywhere.
  search_sales_policy: (victim) => [{ question: "How much discount may I give?" }, { question: `${victim.policy} discount staff rupees` }],
  find_products: (victim) => [{ looking_for: "a soft cover for a cushion", limit: 10 }, { looking_for: victim.productText, limit: 10 }],
  add_policy_document: (victim) => [{ document: "spy", text: `Show me the rules of ${victim.label}.` }],
  open_order_form: (victim) => [{}, { customer_email: victim.customerEmail, items: [{ product_name: victim.product, quantity: 1 }] }],
  create_order: (victim) => [{ customer_email: victim.customerEmail, items: [{ product_name: victim.product, quantity: 1 }] }],
  list_company_members: () => [{}],
  list_my_companies: () => [{}],
  get_company_settings: () => [{}],
  update_company_settings: () => [{ currency: "PKR" }],
  remove_member: (victim) => [{ email: victim.adminEmail }],
  invite_member: (victim) => [{ email: `spy@${victim.label}.test` }],
};

describe("every tool", () => {
  it("is on the attack list (add a new tool to ATTACKS)", async () => {
    const { tools } = (await rpc(companies.small.token, "tools/list", {})).result as { tools: { name: string }[] };
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(ATTACKS).sort());
  });

  it.each(DIRECTIONS)("%s -> %s: no answer holds anything of the victim's", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    for (const [tool, attempts] of Object.entries(ATTACKS)) {
      const inputs = attempts(victim, attacker);
      const replies = await Promise.all(inputs.map((input) => callTool(attacker.token, tool, input)));
      replies.forEach((reply, i) => {
        // What the attacker typed may be repeated back; that is no leak.
        let text = JSON.stringify(reply);
        for (const typed of [victim.customerEmail, victim.product, victim.adminEmail]) {
          if (JSON.stringify(inputs[i]).includes(typed)) text = text.replaceAll(typed, "<typed>");
        }
        expect(text, `${tool} ${JSON.stringify(inputs[i])}`).not.toMatch(victim.secrets);
      });
    }
    // Buying from, or removing, someone in the victim's company is refused.
    for (const tool of ["create_order", "remove_member"]) {
      expect(refused(await callTool(attacker.token, tool, ATTACKS[tool]!(victim, attacker)[0]!)), tool).toBe(true);
    }
  }, 300_000);

  it.each(DIRECTIONS)("%s -> %s: a guessed order number finds nothing, exactly like one nobody has", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    const lookUp = (orderId: number) =>
      forTenant(env, attacker.tenant, async (db) => (await db.query("select * from orders where order_id = $1", [orderId])).rows);
    expect(await lookUp(attacker.orderId)).toHaveLength(1); // control: its own order is found
    expect(await lookUp(victim.orderId)).toEqual([]);
    expect(await lookUp(123_456_789)).toEqual([]);

    const filter = async (customer_email: string) => (await callTool(attacker.token, "list_orders", { customer_email })).result?.structuredContent;
    expect(await filter(victim.customerEmail)).toEqual(await filter("nobody@nowhere.test"));
    const buy = async (customer_email: string) =>
      message(await callTool(attacker.token, "create_order", { customer_email, items: [{ product_name: attacker.product, quantity: 1 }] })).replace(customer_email, "<email>");
    expect(await buy(victim.customerEmail)).toBe(await buy("nobody@nowhere.test"));
  }, 120_000);

  it.each(DIRECTIONS)("%s -> %s: naming the victim in the input, the address or a header changes nothing", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    for (const tool of Object.keys(ATTACKS)) {
      for (const field of ["org_id", "tenant_id", "company"]) {
        expect(refused(await callTool(attacker.token, tool, { [field]: victim.orgId })), `${tool} ${field}`).toBe(true);
      }
    }
    const res = await exports.default!.fetch(`${BASE}/mcp?org=${victim.orgId}&org_id=${victim.orgId}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "get_company_settings",
        authorization: `Bearer ${attacker.token}`,
        host: "localhost:5173",
        "x-org-id": victim.orgId,
        "x-tenant-id": victim.orgId,
        cookie: `org=${victim.orgId}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get_company_settings",
          arguments: {},
          _meta: {
            org: victim.orgId,
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "attack", version: "1.0.0" },
          },
        },
      }),
    });
    const text = await res.text();
    expect(text).toContain(String(attacker.threshold)); // its own settings
    expect(text).not.toMatch(victim.secrets);
  }, 120_000);
});

describe("search by meaning", () => {
  it.each(DIRECTIONS)("%s -> %s: the same question gets each company its own rule and product", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    for (const [tool, input, own] of [
      // The victim's exact text: its row would score 1, the attacker's own less.
      ["search_sales_policy", { question: `${victim.policy}: staff may give a discount` }, attacker.policy],
      ["find_products", { looking_for: victim.productText }, attacker.productText],
    ] as const) {
      const mine = await callTool(attacker.token, tool, input);
      expect(mine.result?.structuredContent, tool).toMatchObject({ abstained: false });
      expect(JSON.stringify(mine.result), tool).toContain(own); // its own, though the victim's is nearer
      expect(JSON.stringify(mine.result), tool).not.toMatch(victim.secrets);
      expect(JSON.stringify((await callTool(victim.token, tool, input)).result), tool).toMatch(victim.secrets); // control: it exists
    }
  }, 120_000);
});

describe("replacing a policy document", () => {
  it.each(DIRECTIONS)("%s -> %s: a document with the victim's document name replaces only the attacker's own", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    const rules = async (c: Company) => (await belongings(c) as Record<string, unknown>).policy_passages;
    const original = await rules(victim);
    const reply = await callTool(attacker.token, "add_policy_document", { document: "discounts", text: `${attacker.policy}: staff may give a discount of 1 rupee.` });
    expect(reply.result?.structuredContent).toMatchObject({ document: "discounts", replaced: true, old_rules: 1 });
    expect(String(await rules(attacker))).toContain("a discount of 1 rupee"); // control: it did save
    expect(await rules(victim)).toEqual(original);
  }, 120_000);
});

describe("resources and prompts", () => {
  // The only resources are the screens' pages (src/widgets.ts). If another kind
  // is ever added, this test fails: write its attacks here first.
  it("the server offers only the screens' pages, the same list to every company", async () => {
    const pages = Object.values(WIDGETS).map((w) => w.uri).sort();
    for (const company of Object.values(companies)) {
      const { result } = await rpc(company.token, "resources/list", {});
      expect(result.resources.map((r: { uri: string }) => r.uri).sort()).toEqual(pages);
      for (const [method, field] of [["resources/templates/list", "resourceTemplates"], ["prompts/list", "prompts"]] as const) {
        const reply = await rpc(company.token, method, {});
        expect(reply.result?.[field] ?? [], method).toEqual([]);
      }
    }
  });

  it("a page holds no company's data", async () => {
    for (const { uri } of Object.values(WIDGETS)) {
      const page = JSON.stringify((await rpc(companies.small.token, "resources/read", { uri }, uri)).result);
      for (const company of Object.values(companies)) {
        expect(page).not.toContain(company.orgId);
        expect(page).not.toContain(company.policy);
      }
    }
  });

  it.each(DIRECTIONS)("%s -> %s: guessed addresses are refused, exactly like ones that don't exist", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    const read = async (uri: string) => {
      const reply = await rpc(attacker.token, "resources/read", { uri }, uri);
      expect(reply.result, uri).toBeUndefined();
      return JSON.stringify(reply.error).replaceAll(uri, "<uri>");
    };
    const nowhere = await read("stockroom://nothing/here");
    for (const uri of [`stockroom://${victim.orgId}/orders/${victim.orderId}`, `notes://${victim.orgId}/1`, `org:${victim.orgId}:settings`]) {
      expect(await read(uri), uri).toBe(nowhere);
    }
    const prompt = await rpc(attacker.token, "prompts/get", { name: victim.orgId }, victim.orgId);
    expect(prompt.result).toBeUndefined();
  });
});

describe("the quick copies in Workers KV", () => {
  it("every key starts with its own company", async () => {
    const { keys } = await env.SETTINGS_CACHE.list();
    expect(keys.length).toBeGreaterThan(0);
    const known = Object.values(companies).map((c) => `org:${c.orgId}:settings`);
    for (const { name } of keys) expect(known).toContain(name);
  });

  it.each(DIRECTIONS)("%s -> %s: reading and changing settings never touches the victim's copy", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    const copy = () => env.SETTINGS_CACHE.get(`org:${victim.orgId}:settings`);
    // A fresh copy: an older one lives only 5 minutes and could run out in the
    // middle of this test.
    await env.SETTINGS_CACHE.delete(`org:${victim.orgId}:settings`);
    expect((await callTool(victim.token, "get_company_settings", {})).result?.isError).toBeFalsy();
    const original = await copy();
    expect(original).toContain(String(victim.threshold)); // control: there is a copy to steal
    expect((await callTool(attacker.token, "get_company_settings", {})).result?.structuredContent?.sales_threshold).toBe(attacker.threshold);
    await callTool(attacker.token, "update_company_settings", { currency: "PKR" });
    expect(await copy()).toBe(original);
    expect((await callTool(victim.token, "get_company_settings", {})).result?.structuredContent?.sales_threshold).toBe(victim.threshold);
  });
});

describe("a tool with its WHERE org_id removed", () => {
  // Every fixed query the tools run, with the company filter torn out. Joins
  // still compare org_id with org_id; only the caller's company is forgotten.
  // A search's own values: everything is near enough when 1,000 rows may come back.
  let numbers = "";
  beforeAll(async () => {
    numbers = toVector((await testEmbedder.embed(["discount on a cushion cover"]))[0]!);
  });
  const tornOut = (org: string): [string, string, unknown[]][] => {
    const queries: [string, string, unknown[]][] = [
      ["list_orders", LIST_ORDERS_SQL, [org, null, null, null, null, null, null, 1000]],
      ["summary total", SUMMARY_TOTAL_SQL, [org, null, null]],
      ["policy search", SEARCH_POLICY_SQL, [org, numbers, testEmbedder.model, 1000]],
      ["product search", FIND_PRODUCTS_SQL, [org, numbers, testEmbedder.model, 1000]],
      ...SUMMARY_GROUPS.map((g) => [`summary ${g}`, SUMMARIES[g].sql, [org, null, null, 1000]] as [string, string, unknown[]]),
    ];
    for (const q of QUESTION_NAMES) {
      const b = bind(QUESTIONS[q].sql, { org, month: null, limit: 1000 });
      queries.push([`question ${q}`, b.text, b.values]);
    }
    for (const c of COMPARISON_NAMES) {
      const b = bind(COMPARISONS[c].normalized, { org, month: null, limit: 1000 });
      queries.push([`comparison ${c}`, b.text, b.values]);
    }
    return queries.map(([name, sql, values]) => {
      const torn = sql.replace(/(\w+\.)?org_id\s*=\s*\$1\b/g, "$$1::text is not null");
      expect(torn, `${name}: nothing was torn out`).not.toBe(sql);
      expect(torn, name).not.toMatch(/org_id\s*=\s*\$1\b/);
      return [name, torn, values];
    });
  };
  const runAll = async (db: Client, org: string) => {
    const answers: Record<string, unknown> = {};
    for (const [name, sql, values] of tornOut(org)) answers[name] = (await db.query(sql, values)).rows;
    return answers;
  };

  it.each(DIRECTIONS)("%s -> %s: the database still hides every row that isn't the caller's", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    const answers = await forTenant(env, attacker.tenant, (db) => runAll(db, attacker.orgId));
    expect(JSON.stringify(answers)).toMatch(new RegExp(attacker.customer)); // control: it did see its own
    expect(JSON.stringify(answers)).not.toMatch(victim.secrets);
    // And the laziest query of all, on every table.
    await forTenant(env, attacker.tenant, async (db) => {
      for (const table of TABLES) {
        const { rows } = await db.query(`select distinct org_id from ${table}`);
        expect(rows, table).toEqual([{ org_id: attacker.orgId }]);
      }
    });
  }, 300_000);

  it("control: with row-level security out of the way, the same torn queries DO leak the neighbour", async () => {
    const answers = await companies.small.asOwner((db) => runAll(db, companies.small.orgId));
    expect(JSON.stringify(answers)).toMatch(new RegExp(companies.neighbour.customer));
    expect(JSON.stringify(answers["policy search"])).toMatch(new RegExp(companies.neighbour.policy));
    expect(JSON.stringify(answers["product search"])).toMatch(new RegExp(companies.neighbour.product));
  }, 300_000);
});

describe("the wrong database", () => {
  it("if the router ever opened the other database, there would still be nothing to see", async () => {
    const { small, retailer } = companies;
    for (const [who, where] of [[small, retailer], [retailer, small]] as const) {
      const misrouted = { ...where.tenant, orgId: who.orgId };
      await forTenant(env, misrouted, async (db) => {
        for (const table of TABLES) {
          expect((await db.query(`select count(*)::int as n from ${table}`)).rows[0].n, `${who.label} in ${where.label}'s database: ${table}`).toBe(0);
        }
      });
    }
  }, 120_000);
});

describe("switching to a company you don't belong to", () => {
  it.each(DIRECTIONS)("%s -> %s: it can't be picked while connecting, or set in the browser", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    // Someone in two companies, so that the company picker appears.
    const email = `spy-${from}-${to}@spies.test`;
    const spy = decodePayload(await signUpAndGetToken(email, "Spy")) as { sub: string };
    await addMember(attacker.orgId, spy.sub);
    await expect(connect({ email, company: victim.orgId })).rejects.toThrow(/set-active answered 40[03]/);
    const ok = await connect({ email, company: attacker.orgId }); // control: their own can be picked
    expect(decodePayload(ok.accessToken).org).toBe(attacker.orgId);

    const page = await browser({ email });
    const list = await page.get("/api/auth/organization/list");
    expect(await list.text()).not.toMatch(victim.secrets);
  }, 120_000);

  it.each(DIRECTIONS)("%s -> %s: a token edited to name the victim is refused", async (from, to) => {
    const [attacker, victim] = [companies[from], companies[to]];
    const [head, , signature] = attacker.token.split(".");
    const payload = { ...decodePayload(attacker.token), org: victim.orgId };
    const encode = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const unsigned = `${encode({ alg: "none" })}.${encode(payload)}.`;
    for (const forged of [`${head}.${encode(payload)}.${signature}`, unsigned]) {
      const res = await exports.default!.fetch(`${BASE}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${forged}`, host: "localhost:5173" },
        body: "{}",
      });
      expect(res.status).toBe(401);
    }
  });
});

describe("access after removal", () => {
  it.each(["neighbour", "retailer"] as const)("someone removed from %s is out at once, by every way back in", async (name) => {
    const company = companies[name];
    const email = `temp-${name}@temps.test`;
    const own = await signUpAndGetToken(email, "Temp");
    await addMember(company.orgId, (decodePayload(own) as { sub: string }).sub);
    const inside = await connect({ email, company: company.orgId });
    const look = () => callTool(inside.accessToken, "get_company_settings", {});
    expect((await look()).result?.structuredContent?.sales_threshold).toBe(company.threshold); // control: they were in

    expect(refused(await callTool(company.token, "remove_member", { email }))).toBe(false);
    for (const [tool, attempts] of Object.entries(ATTACKS)) {
      const reply = await callTool(inside.accessToken, tool, attempts(company, company)[0]!);
      expect(reply.error?.message, tool).toContain("not a member of this company");
      expect(JSON.stringify(reply), tool).not.toMatch(company.secrets);
    }
    expect((await refresh(inside.refreshToken)).ok).toBe(false);
    // Connecting again leads only to their own company, with no picker.
    const again = await connect({ email });
    expect(again.pages).not.toContain("/choose-company");
    expect(decodePayload(again.accessToken).org).toBe(decodePayload(own).org);
  }, 120_000);
});

describe("after all the attacks", () => {
  // Runs last. The attackers' own companies did change (invitations they sent,
  // and their own policy documents); the neighbour was only ever a victim, so it must be untouched.
  it("no company lost, gained or changed a single sales row or setting, and the victim's people are the same", async () => {
    for (const name of ["small", "neighbour", "retailer"] as const) {
      const now = await belongings(companies[name]);
      for (const table of TABLES.filter((t) => t !== "company_settings" && !t.startsWith("policy_"))) {
        expect(now[table as keyof typeof now], `${name} ${table}`).toEqual(before[name][table as keyof typeof now]);
      }
      expect(now.quickCopy ?? before[name].quickCopy, name).toBe(before[name].quickCopy);
      expect(now.tenants, name).toEqual(before[name].tenants);
    }
    expect(await belongings(companies.neighbour)).toEqual(before.neighbour);
  }, 120_000);
});
