// list_orders and get_sales_summary (step 6), called through /mcp with a real
// token, against the real test database with the sample data.
import { beforeAll, describe, expect, it } from "vitest";
import { asOwner } from "./owner-db";
import { seedCompany } from "../scripts/seed-lib";
import { decodePayload, signUpAndGetToken } from "./auth-helpers";
import { callTool, rpc } from "./mcp-client";

interface Order {
  order_id: number;
  ordered_at: string;
  customer: string;
  customer_email: string;
  lines: number;
  units: number;
  total: number;
}

let seeded = "";
let empty = "";
let seededOrg = "";
beforeAll(async () => {
  seeded = await signUpAndGetToken("owner@stockroom-reports.test", "Owner");
  empty = await signUpAndGetToken("other@empty-reports.test", "Other");
  seededOrg = String(decodePayload(seeded).org);
  await asOwner((db) => seedCompany(db, seededOrg));
});

// Asks the database directly, to check the tools' answers another way.
const count = async (sql: string, values: unknown[]) =>
  asOwner(async (db) => Number((await db.query(sql, values)).rows[0].n));

describe("list_orders", () => {
  it("is listed as read-only", async () => {
    const reply = await rpc(seeded, "tools/list", {});
    for (const name of ["list_orders", "get_sales_summary"]) {
      const tool = reply.result.tools.find((t: any) => t.name === name);
      expect(tool?.annotations?.readOnlyHint, name).toBe(true);
    }
  });

  // Claude cuts a tool's answer at about 150,000 characters, and the table would
  // then get nothing it can read. The largest page must stay far below that.
  it("keeps the largest page small enough for every app", async () => {
    const reply = await callTool(seeded, "list_orders", { limit: 50 });
    expect((reply.result!.structuredContent!.orders as Order[]).length).toBe(50);
    expect(JSON.stringify(reply.result).length).toBeLessThan(50_000);
  });

  it("returns the newest 20 orders and a cursor for the next page", async () => {
    const reply = await callTool(seeded, "list_orders", {});
    const { orders, next_cursor } = reply.result!.structuredContent as { orders: Order[]; next_cursor: string | null };
    expect(orders).toHaveLength(20);
    expect(next_cursor).toBeTruthy();
    const keys = orders.map((o) => `${o.ordered_at}#${String(o.order_id).padStart(6, "0")}`);
    expect(keys).toEqual([...keys].sort().reverse()); // newest first
  });

  it("pages through every order exactly once, by following next_cursor", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const reply = await callTool(seeded, "list_orders", { limit: 50, ...(cursor ? { cursor } : {}) });
      const page = reply.result!.structuredContent as { orders: Order[]; next_cursor: string | null };
      seen.push(...page.orders.map((o) => o.order_id));
      cursor = page.next_cursor;
      pages++;
    } while (cursor && pages < 10);
    const all = await count("select count(*) as n from orders where org_id = $1", [seededOrg]);
    expect(seen).toHaveLength(all); // 111 orders: pages of 50, 50 and 11
    expect(new Set(seen).size).toBe(all); // none twice
    expect(pages).toBe(3);
  }, 180_000);

  it("filters by customer email, product name and date range", async () => {
    const { email, product } = await asOwner(async (db) => ({
      email: (await db.query("select email from customers where org_id = $1 order by customer_id limit 1", [seededOrg])).rows[0].email as string,
      product: (await db.query("select name from products where org_id = $1 order by product_id limit 1", [seededOrg])).rows[0].name as string,
    }));

    const byCustomer = (await callTool(seeded, "list_orders", { customer_email: email.toUpperCase(), limit: 50 })).result!
      .structuredContent!.orders as Order[];
    expect(byCustomer.length).toBeGreaterThan(0);
    expect(byCustomer.every((o) => o.customer_email === email)).toBe(true);

    const byProduct = (await callTool(seeded, "list_orders", { product_name: product, limit: 50 })).result!
      .structuredContent!.orders as Order[];
    const withProduct = await count(
      `select count(distinct i.order_id) as n from order_items i
         join products p on p.org_id = i.org_id and p.product_id = i.product_id
        where i.org_id = $1 and p.name = $2`,
      [seededOrg, product],
    );
    expect(byProduct).toHaveLength(Math.min(withProduct, 50));

    const november = (await callTool(seeded, "list_orders", { from: "2026-11-01", to: "2026-11-30", limit: 50 })).result!
      .structuredContent!.orders as Order[];
    expect(november.length).toBeGreaterThan(0);
    expect(november.every((o) => o.ordered_at.startsWith("2026-11"))).toBe(true);
  });

  it("each order's total matches its lines in order_items", async () => {
    const [first] = (await callTool(seeded, "list_orders", { limit: 1 })).result!.structuredContent!.orders as Order[];
    const total = await asOwner(async (db) =>
      Number((await db.query(
        "select sum(quantity * unit_price) as t from order_items where org_id = $1 and order_id = $2",
        [seededOrg, first!.order_id],
      )).rows[0].t),
    );
    expect(first!.total).toBe(total);
  });

  it("gives clear, recoverable errors for a bad cursor, a bad date and dates the wrong way round", async () => {
    const badCursor = await callTool(seeded, "list_orders", { cursor: "not-a-real-cursor" });
    expect(badCursor.result?.isError).toBe(true);
    expect(badCursor.result!.content[0]!.text).toMatch(/cursor/);

    const badDate = await callTool(seeded, "list_orders", { from: "2026-02-30" });
    expect(badDate.result?.isError ?? Boolean(badDate.error)).toBe(true);

    const backwards = await callTool(seeded, "list_orders", { from: "2026-12-01", to: "2026-01-01" });
    expect(backwards.result?.isError).toBe(true);
    expect(backwards.result!.content[0]!.text).toMatch(/Swap/);
  });

  it("refuses a limit above 50, so a page always fits in the model's context", async () => {
    const reply = await callTool(seeded, "list_orders", { limit: 500 });
    expect(reply.result?.isError ?? Boolean(reply.error)).toBe(true);
  });

  it("shows nothing to a company with no orders", async () => {
    const reply = await callTool(empty, "list_orders", {});
    expect(reply.result!.structuredContent).toEqual({ orders: [], next_cursor: null });
  });
});

describe("get_sales_summary", () => {
  const revenueOf = (sql: string) => count(sql, [seededOrg]);

  it("by month: twelve months that add up to the grand total", async () => {
    const reply = await callTool(seeded, "get_sales_summary", { group_by: "month" });
    const { groups, total } = reply.result!.structuredContent as {
      groups: { month: string; revenue: number; orders: number }[];
      total: { revenue: number; orders: number; units: number };
    };
    expect(groups).toHaveLength(12);
    const sum = groups.reduce((s, g) => s + g.revenue, 0);
    expect(sum).toBeCloseTo(total.revenue, 2);
    expect(total.revenue).toBe(await revenueOf("select sum(quantity * unit_price)::float8 as n from order_items where org_id = $1"));
    expect(groups.reduce((s, g) => s + g.orders, 0)).toBe(total.orders);
  });

  it("by month: a limit keeps the LATEST months, still oldest first", async () => {
    const months = async (top: number) =>
      ((await callTool(seeded, "get_sales_summary", { group_by: "month", top })).result!.structuredContent!.groups as { month: string }[]).map((g) => g.month);
    expect(await months(3)).toEqual((await months(24)).slice(-3));
  });

  it("by product: the top 3, highest revenue first, while the total still covers every product", async () => {
    const reply = await callTool(seeded, "get_sales_summary", { group_by: "product", top: 3 });
    const { groups, total } = reply.result!.structuredContent as {
      groups: { product: string; revenue: number }[];
      total: { revenue: number };
    };
    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.revenue)).toEqual([...groups.map((g) => g.revenue)].sort((a, b) => b - a));
    expect(groups.reduce((s, g) => s + g.revenue, 0)).toBeLessThan(total.revenue);
  });

  it("by customer, for one month only", async () => {
    const reply = await callTool(seeded, "get_sales_summary", { group_by: "customer", from: "2026-11-01", to: "2026-11-30" });
    const { groups, total } = reply.result!.structuredContent as {
      groups: { customer: string; customer_email: string; revenue: number }[];
      total: { revenue: number };
    };
    const november = await revenueOf(
      `select sum(i.quantity * i.unit_price)::float8 as n from order_items i
         join orders o on o.org_id = i.org_id and o.order_id = i.order_id
        where i.org_id = $1 and o.ordered_at between '2026-11-01' and '2026-11-30'`,
    );
    expect(total.revenue).toBe(november);
    expect(groups[0]).toHaveProperty("customer_email");
  });

  it("refuses an unknown grouping instead of guessing", async () => {
    const reply = await callTool(seeded, "get_sales_summary", { group_by: "city; drop table orders" });
    expect(reply.result?.isError ?? Boolean(reply.error)).toBe(true);
  });

  it("gives zeros, not an error, to a company with no sales", async () => {
    const reply = await callTool(empty, "get_sales_summary", { group_by: "month" });
    expect(reply.result!.structuredContent).toEqual({ group_by: "month", groups: [], total: { revenue: 0, orders: 0, units: 0 } });
  });
});
