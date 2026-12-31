// THE DATA MATRIX (book lessons 19.8 to 19.12): proof that one company can
// never reach another company's rows, by any route.
//
// Two companies, A and B, each get the sample data. B also gets a few rows
// with a marker ("Only-In-B") that A must never see. Then, acting as A, the
// tests try every table and every tool:
//
//   1. the guards are in place      roles, policies, functions, views, TRUNCATE
//   2. reads                         A sees only A's rows; no company = no rows
//   3. writes                        A can't write, change or delete B's rows
//   4. one shared connection         100 calls, A then B, never mix
//   5. every tool                    no B data in any answer; "not found" the same
//   6. planted bugs                  the checks above really CAN fail
//   7. the query check               catches what row-level security hides
//
// Which check catches which planted bug is written up in NOTES.md.
import { FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL } from "../src/orders";
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { LIST_ORDERS_SQL, SUMMARIES, SUMMARY_GROUPS, SUMMARY_TOTAL_SQL } from "../src/reports";
import { COMPARISONS, COMPARISON_NAMES, QUESTIONS, QUESTION_NAMES, bind } from "../src/sales";
import { FIND_PRODUCTS_SQL, OTHER_MODEL_SQL, SEARCH_POLICY_SQL } from "../src/search-sql";
import { seedCompany } from "../scripts/seed-lib";
import ordersSource from "../src/orders.ts?raw";
import policiesSource from "../src/policies.ts?raw";
import settingsSource from "../src/settings.ts?raw";
import { decodePayload, signUpAndGetToken } from "./auth-helpers";
import { callTool } from "./mcp-client";
import { asOwner } from "./owner-db";

const TABLES = ["categories", "customers", "products", "orders", "order_items", "company_settings", "policy_documents", "policy_passages"] as const;
// A list of 1,024 numbers, for rows whose meaning doesn't matter.
const ANY_VECTOR = "array_fill(1::real, array[1024])::vector";
const MARKER = /only-in-b/i;
const B_EMAIL = "only-in-b@b-company.test";
const B_PRODUCT = "Only-In-B Widget";

let tokenA = "";
let orgA = "";
let orgB = "";

beforeAll(async () => {
  tokenA = await signUpAndGetToken("owner@company-a.test", "Owner A");
  const tokenB = await signUpAndGetToken("owner@company-b.test", "Owner B");
  orgA = String(decodePayload(tokenA).org);
  orgB = String(decodePayload(tokenB).org);
  await asOwner(async (db) => {
    await seedCompany(db, orgA);
    await seedCompany(db, orgB);
    // Migration 007's table: one settings row each.
    for (const org of [orgA, orgB]) {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [org]);
      await db.query("insert into company_settings (org_id, updated_by) values ($1, 'test')", [org]);
      // Migration 008's tables: one policy document with one rule each.
      await db.query("insert into policy_documents (org_id, document_id, title, updated_by) values ($1, 'discounts', 'Discounts', 'test')", [org]);
      await db.query(
        `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model) values ($1, 'discounts', 1, $2, ${ANY_VECTOR}, 'test')`,
        [org, org === orgB ? "Only-In-B discount rule." : "A's discount rule."],
      );
      await db.query("commit");
    }
    // Rows only B has, so any leak to A is easy to spot.
    await db.query("begin");
    await db.query("select set_config('app.tenant_id', $1, true)", [orgB]);
    await db.query("update customers set name = 'Only-In-B Customer', email = $2 where org_id = $1 and customer_id = 1", [orgB, B_EMAIL]);
    await db.query("update products set name = $2 where org_id = $1 and product_id = 1", [orgB, B_PRODUCT]);
    await db.query("commit");
  });
});

// Runs `work` as the Worker's role with a company set, then ALWAYS rolls
// back, so attempted writes leave nothing behind. Raw errors come through,
// so a test can see WHY something was refused.
async function rawAs<T>(orgId: string | null, work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(env, "HYPERDRIVE", async (db) => {
    await db.query("begin");
    try {
      if (orgId) await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      return await work(db);
    } finally {
      await db.query("rollback");
    }
  });
}

// The error message a statement raises, or null if it went through.
async function refusal(db: Client, sql: string, params: unknown[]): Promise<string | null> {
  await db.query("savepoint s");
  try {
    await db.query(sql, params);
    await db.query("release savepoint s");
    return null;
  } catch (err) {
    await db.query("rollback to savepoint s");
    return (err as Error).message;
  }
}

// One row for another company, per table: what a buggy or hostile write would try.
const foreignRow = (org: string): Record<(typeof TABLES)[number], [string, unknown[]]> => ({
  categories: ["insert into categories (org_id, category_id, name) values ($1, 9001, 'Planted')", [org]],
  customers: ["insert into customers (org_id, customer_id, name, email, city) values ($1, 9001, 'Planted', 'planted@x.test', 'X')", [org]],
  products: ["insert into products (org_id, product_id, category_id, name, list_price) values ($1, 9001, 1, 'Planted', 1)", [org]],
  orders: ["insert into orders (org_id, order_id, customer_id, ordered_at) values ($1, 9001, 2, current_date)", [org]],
  order_items: ["insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, 1001, 9001, 1, 1)", [org]],
  company_settings: ["insert into company_settings (org_id, updated_by) values ($1, 'planted')", [org]],
  policy_documents: ["insert into policy_documents (org_id, document_id, title, updated_by) values ($1, 'planted', 'Planted', 'x')", [org]],
  policy_passages: [`insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model) values ($1, 'discounts', 99, 'Planted', ${ANY_VECTOR}, 'test')`, [org]],
});

// THE WRITE CHECK of the matrix: acting as A, every attempt to write a row
// for B must be refused. Returns the tables where it was NOT refused.
async function writesLetThrough(): Promise<string[]> {
  return rawAs(orgA, async (db) => {
    const leaks: string[] = [];
    for (const [table, [sql, params]] of Object.entries(foreignRow(orgB))) {
      const message = await refusal(db, sql, params);
      if (message === null) leaks.push(table); // written: a leak
      // Refused for some other reason (a timeout, a dropped connection):
      // that proves nothing either way, so say so instead of guessing.
      else if (!/row-level security/.test(message)) throw new Error(`${table}: refused, but not by row-level security: ${message}`);
    }
    return leaks;
  });
}

// THE TOOL-READ CHECK of the matrix: list_orders' query, run the way the
// tool runs it, must return A's orders and only A's.
async function listOrdersAsTool(sql: string, run: "forTenant" | "outside forTenant") {
  const params = [orgA, null, null, null, null, null, null, 500];
  const query = (db: Client) => db.query<{ customer: string }>(sql, params).then((r) => r.rows);
  return run === "forTenant" ? forTenant(env, { orgId: orgA, tier: "shared", database: "HYPERDRIVE" }, query) : withDb(env, "HYPERDRIVE", query);
}

describe("1. the guards are in place", () => {
  it("every sales table has row-level security enabled AND forced", async () => {
    const rows = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query(
        "select relname, relrowsecurity, relforcerowsecurity from pg_class where relname = any($1) and relnamespace = 'public'::regnamespace order by relname",
        [TABLES],
      )).rows,
    );
    expect(rows).toHaveLength(TABLES.length);
    for (const r of rows) expect(r, r.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it("every sales table has the tenant policy, for all commands and all roles, with USING and WITH CHECK", async () => {
    const rows = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query(
        "select tablename, cmd, roles, qual, with_check from pg_policies where schemaname = 'public' order by tablename",
      )).rows,
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual([...TABLES].sort());
    for (const r of rows) {
      expect(r.cmd, r.tablename).toBe("ALL");
      expect(String(r.roles), r.tablename).toMatch(/public/);
      expect(r.qual, r.tablename).toMatch(/org_id = current_setting\('app\.tenant_id'::text, true\)/);
      expect(r.with_check, r.tablename).toBe(r.qual);
    }
  });

  it("the Worker's role can't run any SECURITY DEFINER function (it would skip the policies)", async () => {
    const rows = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query(
        `select n.nspname || '.' || p.proname as fn
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.prosecdef
            and n.nspname not in ('pg_catalog', 'information_schema')
            and has_function_privilege(current_user, p.oid, 'execute')`,
      )).rows,
    );
    expect(rows).toEqual([]);
  });

  it("the Worker's role can't read any view that isn't security_invoker, or any materialized view", async () => {
    const rows = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query(
        `select c.relname, c.relkind
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('v', 'm')
            and n.nspname not in ('pg_catalog', 'information_schema')
            and has_table_privilege(current_user, c.oid, 'select')
            and (c.relkind = 'm' or not coalesce('security_invoker=true' = any(c.reloptions), false))`,
      )).rows,
    );
    expect(rows).toEqual([]);
  });

  it("no role may TRUNCATE a sales table (TRUNCATE ignores row-level security)", async () => {
    const owner = await asOwner(async (db) =>
      (await db.query("select current_user as name, rolsuper from pg_roles where rolname = current_user")).rows[0],
    );
    for (const role of ["stockroom_app", ...(owner.rolsuper ? [] : [owner.name])]) {
      const rows = await withDb(env, "HYPERDRIVE", async (db) =>
        (await db.query(
          "select t from unnest($1::text[]) t where has_table_privilege($2, 'public.' || t, 'truncate')",
          [TABLES, role],
        )).rows,
      );
      expect(rows, role).toEqual([]);
    }
  });
});

describe("2. reads", () => {
  it("as A, every table shows rows, and only A's", async () => {
    for (const table of TABLES) {
      const r = await forTenant(env, { orgId: orgA, tier: "shared", database: "HYPERDRIVE" }, async (db) =>
        (await db.query(`select count(*)::int as total, count(*) filter (where org_id <> $1)::int as others from ${table}`, [orgA])).rows[0],
      );
      expect(r.total, table).toBeGreaterThan(0);
      expect(r.others, table).toBe(0);
    }
  });

  it("with no company set, every table shows NOTHING (fails closed)", async () => {
    for (const table of TABLES) {
      const n = await withDb(env, "HYPERDRIVE", async (db) => (await db.query(`select count(*)::int as n from ${table}`)).rows[0].n);
      expect(n, table).toBe(0);
    }
  });
});

describe("3. writes", () => {
  it("as A, writing a row for B is refused in every table (WITH CHECK)", async () => {
    expect(await writesLetThrough()).toEqual([]);
  });

  it("as A, moving one of A's rows to B is refused", async () => {
    const message = await rawAs(orgA, (db) => refusal(db, "update customers set org_id = $1 where customer_id = 1", [orgB]));
    expect(message).toMatch(/row-level security/);
  });

  it("as A, updating or deleting B's rows changes nothing (USING hides them)", async () => {
    const counts = await rawAs(orgA, async (db) => ({
      updated: (await db.query("update customers set name = 'Hacked' where org_id = $1", [orgB])).rowCount,
      deleted: (await db.query("delete from order_items where org_id = $1", [orgB])).rowCount,
    }));
    expect(counts).toEqual({ updated: 0, deleted: 0 });
    const stillThere = await asOwner(async (db) =>
      (await db.query("select count(*)::int as n from customers where org_id = $1 and email = $2", [orgB, B_EMAIL])).rows[0].n,
    );
    expect(stillThere).toBe(1);
  });
});

describe("4. one shared connection", () => {
  it("100 transactions, A then B, on ONE connection: each sees only its own rows, and nothing in between", async () => {
    await withDb(env, "HYPERDRIVE", async (db) => {
      for (let i = 0; i < 100; i++) {
        const org = i % 2 === 0 ? orgA : orgB;
        // One round trip per transaction: the statements go together, so
        // this stays quick even far from the database. The ids are this
        // test's own, quoted with escapeLiteral.
        const results = (await db.query(
          `begin;
           select set_config('app.tenant_id', ${db.escapeLiteral(org)}, true);
           select count(*)::int as seen, count(*) filter (where org_id <> ${db.escapeLiteral(org)})::int as wrong from orders;
           commit;
           select coalesce(current_setting('app.tenant_id', true), '') as after,
                  (select count(*)::int from orders) as visible_after;`,
        )) as unknown as { rows: Record<string, unknown>[] }[];
        expect(results[2]!.rows[0], `call ${i}`).toMatchObject({ wrong: 0 });
        expect(Number(results[2]!.rows[0]!.seen), `call ${i}`).toBeGreaterThan(0);
        // After COMMIT the company is gone: the next user of this
        // connection starts with no company and sees nothing.
        expect(results[4]!.rows[0], `after call ${i}`).toEqual({ after: "", visible_after: 0 });
      }
    });
  }, 300_000);
});

describe("5. every tool, as A", () => {
  it("no answer from any read tool contains anything of B's", async () => {
    const calls: [string, Record<string, unknown>][] = [
      ["describe_schema", {}],
      ...QUESTION_NAMES.map((question) => ["answer_business_question", { question, limit: 20 }] as [string, Record<string, unknown>]),
      ...COMPARISON_NAMES.map((comparison) => ["compare_designs", { comparison }] as [string, Record<string, unknown>]),
      ...SUMMARY_GROUPS.map((group_by) => ["get_sales_summary", { group_by, top: 24 }] as [string, Record<string, unknown>]),
      ["list_orders", { limit: 50 }],
    ];
    const replies = await Promise.all(calls.map(([name, args]) => callTool(tokenA, name, args)));
    replies.forEach((reply, i) => {
      expect(reply.result?.isError, calls[i]![0]).toBeFalsy();
      expect(JSON.stringify(reply.result), `${calls[i]![0]} ${JSON.stringify(calls[i]![1])}`).not.toMatch(MARKER);
    });
  }, 180_000);

  it("list_orders pages through A's orders only", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const reply = await callTool(tokenA, "list_orders", { limit: 50, ...(cursor ? { cursor } : {}) });
      expect(JSON.stringify(reply.result)).not.toMatch(MARKER);
      seen.push(...reply.result!.structuredContent!.orders.map((o: { order_id: number }) => o.order_id));
      cursor = reply.result!.structuredContent!.next_cursor;
    } while (cursor);
    const own = await asOwner(async (db) => (await db.query("select count(*)::int as n from orders where org_id = $1", [orgA])).rows[0].n);
    expect(seen).toHaveLength(own);
  }, 180_000);

  it("B's customer and product get the SAME 'not found' as ones that don't exist anywhere", async () => {
    const order = (customer_email: string, product_name: string) =>
      callTool(tokenA, "create_order", { customer_email, items: [{ product_name, quantity: 1 }] });
    const ownProduct = await asOwner(async (db) =>
      (await db.query("select name from products where org_id = $1 and product_id = 2", [orgA])).rows[0].name as string,
    );
    const ownEmail = await asOwner(async (db) =>
      (await db.query("select email from customers where org_id = $1 and customer_id = 2", [orgA])).rows[0].email as string,
    );
    const text = (r: Awaited<ReturnType<typeof order>>) => r.result!.content[0]!.text;

    // A customer of B's vs one that exists nowhere: same words, apart from the email itself.
    const bCustomer = text(await order(B_EMAIL, ownProduct)).replace(B_EMAIL, "<email>");
    const noCustomer = text(await order("nobody@nowhere.test", ownProduct)).replace("nobody@nowhere.test", "<email>");
    expect(bCustomer).toBe(noCustomer);

    // The same for a product only B has.
    const bProduct = text(await order(ownEmail, B_PRODUCT)).replace(B_PRODUCT, "<name>");
    const noProduct = text(await order(ownEmail, "Nothing-Like-This")).replace("Nothing-Like-This", "<name>");
    expect(bProduct).toBe(noProduct);

    // And a filter on B's customer finds nothing, exactly like a stranger's.
    const listB = await callTool(tokenA, "list_orders", { customer_email: B_EMAIL });
    const listNobody = await callTool(tokenA, "list_orders", { customer_email: "nobody@nowhere.test" });
    expect(listB.result!.structuredContent).toEqual(listNobody.result!.structuredContent);
  }, 180_000);
});

describe("6. planted bugs: each check above can really fail", () => {
  const restore = `alter policy tenant_isolation on customers
                     using (org_id = current_setting('app.tenant_id', true))
                     with check (org_id = current_setting('app.tenant_id', true))`;

  it("planted bug 1, a policy whose WITH CHECK is true: the write check catches it", async () => {
    await asOwner((db) => db.query("alter policy tenant_isolation on customers with check (true)"));
    try {
      expect(await writesLetThrough()).toEqual(["customers"]); // caught: A could write a row for B
    } finally {
      await asOwner((db) => db.query(restore));
    }
    expect(await writesLetThrough()).toEqual([]); // removed: refused again
  });

  it("control for bug 1: a policy with NO WITH CHECK still refuses, because Postgres then checks new rows with USING", async () => {
    await asOwner(async (db) => {
      await db.query("drop policy tenant_isolation on customers");
      await db.query("create policy tenant_isolation on customers for all using (org_id = current_setting('app.tenant_id', true))");
    });
    try {
      expect(await writesLetThrough()).toEqual([]);
    } finally {
      await asOwner(async (db) => {
        await db.query("drop policy tenant_isolation on customers");
        await db.query(`create policy tenant_isolation on customers for all
                          using (org_id = current_setting('app.tenant_id', true))
                          with check (org_id = current_setting('app.tenant_id', true))`);
      });
    }
  });

  it("planted bug 2, a tool query run outside forTenant: the tool-read check catches it (A sees none of its own orders)", async () => {
    expect((await listOrdersAsTool(LIST_ORDERS_SQL, "forTenant")).length).toBeGreaterThan(0); // correct
    expect(await listOrdersAsTool(LIST_ORDERS_SQL, "outside forTenant")).toEqual([]); // caught
  });

  it("planted bug 3, a query with no org_id in its WHERE: the matrix can NOT catch it, because row-level security still hides B's rows", async () => {
    const noOrgFilter = LIST_ORDERS_SQL.replace("where o.org_id = $1", "where $1::text is not null");
    expect(noOrgFilter).not.toBe(LIST_ORDERS_SQL);
    const correct = await listOrdersAsTool(LIST_ORDERS_SQL, "forTenant");
    const buggy = await listOrdersAsTool(noOrgFilter, "forTenant");
    expect(buggy).toEqual(correct); // the matrix sees no difference: bug 3 slips through it
    // ...so section 7's query check is needed. Here it is, on the bug:
    const asBypass = await asOwner(async (db) => (await db.query(noOrgFilter, [orgA, null, null, null, null, null, null, 500])).rows);
    expect(asBypass.length).toBeGreaterThan(correct.length); // caught: B's orders appear
  });
});

describe("7. the query check: every fixed query filters on the company by itself", () => {
  // Each query, run as a role that SKIPS row-level security, must return
  // exactly what it returns under forTenant. If a query forgot its org_id
  // filter, the role that skips the policies would see B's rows too.
  it("the owner connection used here really skips row-level security (otherwise this check proves nothing)", async () => {
    const skips = await asOwner(async (db) =>
      (await db.query("select rolsuper or rolbypassrls as skips from pg_roles where rolname = current_user")).rows[0].skips,
    );
    expect(skips).toBe(true);
  });

  it("every query behind the tools returns the same rows with and without row-level security", async () => {
    const queries: [string, string, unknown[]][] = [];
    for (const q of QUESTION_NAMES) {
      const b = bind(QUESTIONS[q].sql, { org: orgA, month: null, limit: 20 });
      queries.push([`question ${q}`, b.text, b.values]);
    }
    for (const c of COMPARISON_NAMES) {
      const b = bind(COMPARISONS[c].normalized, { org: orgA, month: null, limit: 20 });
      queries.push([`comparison ${c}`, b.text, b.values]);
    }
    for (const g of SUMMARY_GROUPS) queries.push([`summary ${g}`, SUMMARIES[g].sql, [orgA, null, null, 24]]);
    queries.push(["summary total", SUMMARY_TOTAL_SQL, [orgA, null, null]]);
    queries.push(["list_orders", LIST_ORDERS_SQL, [orgA, null, null, null, null, null, null, 500]]);
    queries.push(["order form customers", FORM_CUSTOMERS_SQL, [orgA, 500]], ["order form products", FORM_PRODUCTS_SQL, [orgA, 500]]);

    for (const [name, sql, values] of queries) {
      const underRls = await forTenant(env, { orgId: orgA, tier: "shared", database: "HYPERDRIVE" }, async (db) => (await db.query(sql, values)).rows);
      const bypassing = await asOwner(async (db) => (await db.query(sql, values)).rows);
      expect(bypassing, name).toEqual(underRls);
    }
  }, 300_000);

  it("every SQL text in the code that touches a sales table filters on org_id = $1 (a search of the queries themselves)", () => {
    const business = /\b(from|join|into|update)\s+(categories|customers|products|orders|order_items|company_settings|policy_documents|policy_passages)\b/i;
    const missing: string[] = [];
    // The finished queries the read tools run, as the code builds them.
    const built: Record<string, string> = {
      list_orders: LIST_ORDERS_SQL,
      "summary total": SUMMARY_TOTAL_SQL,
      "policy search": SEARCH_POLICY_SQL,
      "product search": FIND_PRODUCTS_SQL,
      "policies by another model": OTHER_MODEL_SQL.policy,
      "products by another model": OTHER_MODEL_SQL.product,
      ...Object.fromEntries(SUMMARY_GROUPS.map((g) => [`summary ${g}`, SUMMARIES[g].sql])),
      ...Object.fromEntries(QUESTION_NAMES.map((q) => [`question ${q}`, QUESTIONS[q].sql])),
      ...Object.fromEntries(COMPARISON_NAMES.map((c) => [`comparison ${c}`, COMPARISONS[c].normalized])),
    };
    for (const [name, sql] of Object.entries(built)) {
      if (business.test(sql) && !/\borg_id\s*=\s*\$1\b/.test(sql)) missing.push(name);
    }
    // The statements that write, read straight from src/orders.ts,
    // src/settings.ts and src/policies.ts: each must name org_id and the company parameter $1.
    for (const m of (ordersSource + settingsSource + policiesSource).matchAll(/`([^`]*)`|"((?:[^"\\]|\\.)*)"/g)) {
      const sql = m[1] ?? m[2] ?? "";
      if (business.test(sql) && !(/org_id/.test(sql) && /\$1\b/.test(sql))) missing.push(`written in the code: ${sql.trim().slice(0, 60)}`);
    }
    expect(Object.keys(built).length).toBeGreaterThan(15);
    expect(missing).toEqual([]);
  });
});
