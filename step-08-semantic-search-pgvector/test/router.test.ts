// The tenant router (src/router.ts): each company's calls reach ITS database,
// and a company the server can't place is refused, never sent to a guess.
//
// Two real Postgres databases take part: the shared one, and a second one that
// plays the enterprise company's own (see test/global-setup.ts).
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant, withDb } from "../src/db";
import { databaseFor, placementFrom } from "../src/router";
import { TENANT_DATABASES, type DatabaseName } from "../src/tenant-databases";
import { databasePlan } from "../scripts/migrate-lib";
import { seedCompany } from "../scripts/seed-lib";
import ordersSource from "../src/orders.ts?raw";
import reportsSource from "../src/reports.ts?raw";
import salesSource from "../src/sales.ts?raw";
import settingsSource from "../src/settings.ts?raw";
import membersSource from "../src/members.ts?raw";
import serverSource from "../src/server.ts?raw";
import { BASE, decodePayload, signUpAndGetToken } from "./auth-helpers";
import { callTool } from "./mcp-client";
import { asOwner, asRetailerOwner } from "./owner-db";

const DATABASES = Object.keys(TENANT_DATABASES) as DatabaseName[];
const orgOf = (token: string) => String(decodePayload(token).org);

// What Stockroom's staff do to give a company its own database.
const place = (orgId: string, tier: string, binding: string) =>
  env.AUTH_DB.prepare(`update "tenants" set "tier" = ?, "db_binding" = ? where "org_id" = ?`).bind(tier, binding, orgId).run();
const rowOf = (orgId: string) =>
  env.AUTH_DB.prepare(`select "tier", "db_binding" from "tenants" where "org_id" = ?`).bind(orgId).first();

// The raw HTTP answer to a tool call, for requests refused before any tool runs.
const post = (token: string) =>
  exports.default!.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, host: "localhost:5173" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_orders", arguments: {} } }),
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("placing a company", () => {
  it("accepts only a known database with the matching tier", () => {
    expect(placementFrom({ tier: "shared", db_binding: "HYPERDRIVE" })).toEqual({ tier: "shared", database: "HYPERDRIVE" });
    expect(placementFrom({ tier: "enterprise", db_binding: "HYPERDRIVE_RETAILER" })).toEqual({
      tier: "enterprise",
      database: "HYPERDRIVE_RETAILER",
    });
    for (const [tier, db_binding] of [
      [null, null], // no row at all
      ["enterprise", null],
      ["enterprise", "HYPERDRIVE"], // would put the big customer in the shared database
      ["shared", "HYPERDRIVE_RETAILER"],
      ["enterprise", "HYPERDRIVE_UNKNOWN"],
      ["enterprise", "AUTH_DB"], // a real binding, but not a tenant database
      ["enterprise", "toString"], // a word every JavaScript object has
      ["gold", "HYPERDRIVE_RETAILER"],
    ] as const) {
      expect(placementFrom({ tier, db_binding }), `${tier} ${db_binding}`).toBeNull();
    }
    expect(() => databaseFor({ tier: "enterprise", database: "HYPERDRIVE" })).toThrow();
  });

  it("puts every new company on the list, as a shared customer", async () => {
    const org = orgOf(await signUpAndGetToken("new@router.test", "New"));
    expect(await rowOf(org)).toEqual({ tier: "shared", db_binding: "HYPERDRIVE" });
  });

  it("the list itself refuses a wrong pair, and a second company in a dedicated database", async () => {
    const one = orgOf(await signUpAndGetToken("one@router.test", "One"));
    const two = orgOf(await signUpAndGetToken("two@router.test", "Two"));
    await expect(place(one, "shared", "HYPERDRIVE_RETAILER")).rejects.toThrow(/CHECK/);
    await expect(place(one, "enterprise", "HYPERDRIVE")).rejects.toThrow(/CHECK/);
    await place(one, "enterprise", "HYPERDRIVE_RETAILER");
    await expect(place(two, "enterprise", "HYPERDRIVE_RETAILER")).rejects.toThrow(/UNIQUE/);
    await place(one, "shared", "HYPERDRIVE"); // free it for the tests below
  });
});

describe("a company the server can't place is refused", () => {
  it("missing from the list, or a database name nobody knows: 403, and no tool runs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const token = await signUpAndGetToken("lost@router.test", "Lost");
    const org = orgOf(token);
    expect((await callTool(token, "list_orders", {})).result?.isError).toBeFalsy();

    await place(org, "enterprise", "HYPERDRIVE_UNKNOWN");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const unknown = await post(token);
    expect(unknown.status).toBe(403);

    await env.AUTH_DB.prepare(`delete from "tenants" where "org_id" = ?`).bind(org).run();
    const missing = await post(token);
    expect(missing.status).toBe(403);
    const text = await missing.text();
    expect(text).toContain("isn't set up");
    expect(text).not.toMatch(/HYPERDRIVE|tenants|enterprise/);
    expect(log).not.toHaveBeenCalled(); // no tool call was logged, so none ran
  });
});

describe("a shared company and an enterprise company", () => {
  let shared = "";
  let retailer = "";
  let retailerOrg = "";

  beforeAll(async () => {
    shared = await signUpAndGetToken("small@router.test", "Small shop");
    retailer = await signUpAndGetToken("big@router.test", "Big retailer");
    retailerOrg = orgOf(retailer);
    await place(retailerOrg, "enterprise", "HYPERDRIVE_RETAILER");

    await asOwner((db) => seedCompany(db, orgOf(shared)));
    await asRetailerOwner((db) => seedCompany(db, retailerOrg));
    // A trap: the SAME company also has rows in the shared database, with
    // another name. If the router ever sent it there, the name would show.
    await asOwner(async (db) => {
      await seedCompany(db, retailerOrg);
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [retailerOrg]);
      await db.query("update customers set name = 'WRONG DATABASE' where org_id = $1", [retailerOrg]);
      await db.query("commit");
    });
  });

  const countOrders = (owner: typeof asOwner, org: string) =>
    owner(async (db) => (await db.query("select count(*)::int as n from orders where org_id = $1", [org])).rows[0].n as number);

  it("every read tool answers from the company's own database", async () => {
    for (const [tool, args] of [
      ["describe_schema", {}],
      ["answer_business_question", { question: "monthly_revenue" }],
      ["compare_designs", { comparison: "customer_cities" }],
      ["list_orders", { limit: 50 }],
      ["get_sales_summary", { group_by: "customer" }],
    ] as const) {
      const [small, big] = [await callTool(shared, tool, args), await callTool(retailer, tool, args)];
      expect(big.result?.isError, tool).toBeFalsy();
      expect(JSON.stringify(big), tool).not.toContain("WRONG DATABASE");
      // Same sample data in both, so the same answer: a tool can't tell them
      // apart. Only the page cursor differs, because it carries the company.
      const answer = (reply: typeof big) => ({ ...reply.result?.structuredContent, next_cursor: undefined });
      expect(answer(big), tool).toEqual(answer(small));
    }
  });

  it("a new order is written to the company's own database, and nowhere else", async () => {
    const before = { shared: await countOrders(asOwner, retailerOrg), own: await countOrders(asRetailerOwner, retailerOrg) };
    const { orders } = (await callTool(retailer, "list_orders", { limit: 1 })).result!.structuredContent!;
    const product = await asRetailerOwner(
      async (db) => (await db.query("select name from products where org_id = $1 limit 1", [retailerOrg])).rows[0].name as string,
    );
    const made = await callTool(retailer, "create_order", {
      customer_email: orders[0].customer_email,
      items: [{ product_name: product, quantity: 1 }],
    });
    expect(made.result?.isError, JSON.stringify(made)).toBeFalsy();
    expect(await countOrders(asRetailerOwner, retailerOrg)).toBe(before.own + 1);
    expect(await countOrders(asOwner, retailerOrg)).toBe(before.shared);
  });

  it("the shared company has no rows at all in the dedicated database", async () => {
    expect(await countOrders(asRetailerOwner, orgOf(shared))).toBe(0);
  });

  it("row-level security guards the dedicated database too", async () => {
    // As the Worker's own role, set to a company that isn't the retailer.
    const seen = await forTenant(
      env,
      { orgId: "someone-else", tier: "enterprise", database: "HYPERDRIVE_RETAILER" },
      async (db) => (await db.query("select count(*)::int as n from orders")).rows[0].n,
    );
    expect(seen).toBe(0);
  });

  it("writes one log line per tool call, naming the database and nothing private", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await callTool(shared, "get_sales_summary", { group_by: "month" });
    await callTool(retailer, "create_order", { customer_email: "nobody@secret.test", items: [{ product_name: "Nothing", quantity: 1 }] });
    const lines = log.mock.calls.map(([line]) => line).filter((line) => line?.event === "tool_call");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ tool: "get_sales_summary", outcome: "ok", org: orgOf(shared), database: "HYPERDRIVE" });
    expect(lines[1]).toMatchObject({ tool: "create_order", outcome: "tool_error", org: retailerOrg, database: "HYPERDRIVE_RETAILER" });
    for (const line of lines) {
      expect(Object.keys(line).sort()).toEqual(["database", "event", "ms", "org", "outcome", "request", "tool", "user"]);
      expect(JSON.stringify(line)).not.toMatch(/secret|Nothing/);
    }
    expect(lines[0].request).not.toBe(lines[1].request);
  });
});

describe("every tenant database is built the same way", () => {
  // What describes a database's guards and history, read as the Worker's role.
  const picture = (database: DatabaseName) =>
    withDb(env, database, async (db) => ({
      name: (await db.query("select current_database() as d")).rows[0].d as string,
      same: {
        role: (await db.query("select current_user as u, rolbypassrls, rolsuper from pg_roles where rolname = current_user")).rows,
        migrations: (await db.query("select name from schema_migrations order by name")).rows,
        guards: (
          await db.query(
            `select c.relname, c.relrowsecurity, c.relforcerowsecurity, p.qual, p.with_check
               from pg_class c left join pg_policies p on p.schemaname = 'public' and p.tablename = c.relname
              where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by c.relname`,
          )
        ).rows,
      },
    }));

  it("same migrations, same role, same policies, but really different databases", async () => {
    const [first, ...others] = await Promise.all(DATABASES.map(picture));
    expect(first!.same.role).toEqual([{ u: "stockroom_app", rolbypassrls: false, rolsuper: false }]);
    expect(first!.same.guards.filter((g) => g.relforcerowsecurity)).toHaveLength(6);
    expect(others.length).toBeGreaterThan(0);
    for (const other of others) {
      expect(other.same).toEqual(first!.same);
      expect(other.name).not.toBe(first!.name);
    }
  });

  it("db:migrate:all refuses to start with a missing line, or two lines for one database", () => {
    const PRODUCTION_DATABASE_URL = "postgresql://o:pw-one@ep-a.neon.test/neondb";
    const plan = (RETAILER_DATABASE_URL?: string) =>
      databasePlan(TENANT_DATABASES, { PRODUCTION_DATABASE_URL, RETAILER_DATABASE_URL });
    expect(plan("postgresql://o:pw-two@ep-b.neon.test/neondb").map((d) => [d.name, d.host])).toEqual([
      ["HYPERDRIVE", "ep-a"],
      ["HYPERDRIVE_RETAILER", "ep-b"],
    ]);
    expect(() => plan()).toThrow(/Nothing was changed.*RETAILER_DATABASE_URL/);
    expect(() => plan("postgresql://o:x@ep-a-pooler.neon.test/neondb")).toThrow(/same database/);
    // The message must never repeat what was pasted: it may hold a password.
    expect(() => plan("pw-two")).toThrow(/^(?!.*pw-two).*RETAILER_DATABASE_URL/);
  });
});

describe("no tool knows which kind of customer it serves", () => {
  it("the tools' code never mentions a tier or a database name", () => {
    for (const [file, source] of Object.entries({ serverSource, ordersSource, reportsSource, salesSource, settingsSource, membersSource })) {
      const code = source.replace(/^\s*\/\/.*$/gm, ""); // without comments
      expect(code, file).not.toMatch(/\.tier|\.database|enterprise|HYPERDRIVE|databaseFor|withDb/);
    }
  });
});
