// create_order (step 6): validated, in one transaction, for the signed-in
// user's company only. Called through /mcp with a real token.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { asOwner } from "./owner-db";
import { seedCompany } from "../scripts/seed-lib";
import { decodePayload, signUpAndGetToken } from "./auth-helpers";
import { callTool, rpc } from "./mcp-client";

let seeded = "";
let empty = "";
let seededOrg = "";
let customerEmail = "";
let products: { name: string; list_price: number }[] = [];

beforeAll(async () => {
  seeded = await signUpAndGetToken("owner@stockroom-orders.test", "Owner");
  empty = await signUpAndGetToken("other@empty-orders.test", "Other");
  seededOrg = String(decodePayload(seeded).org);
  await asOwner(async (db) => {
    await seedCompany(db, seededOrg);
    customerEmail = (await db.query("select email from customers where org_id = $1 order by customer_id limit 1", [seededOrg])).rows[0].email;
    products = (
      await db.query("select name, list_price::float8 as list_price from products where org_id = $1 order by product_id limit 3", [seededOrg])
    ).rows;
  });
});

const orderCount = () =>
  asOwner(async (db) => Number((await db.query("select count(*) as n from orders where org_id = $1", [seededOrg])).rows[0].n));

describe("create_order", () => {
  it("is listed as a write tool: not read-only, not destructive, not idempotent", async () => {
    const reply = await rpc(seeded, "tools/list", {});
    const tool = reply.result.tools.find((t: any) => t.name === "create_order");
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
  });

  it("saves the order and its lines, at today's list price, with the next order number", async () => {
    const before = await asOwner(async (db) =>
      Number((await db.query("select max(order_id) as m from orders where org_id = $1", [seededOrg])).rows[0].m),
    );
    const reply = await callTool(seeded, "create_order", {
      customer_email: customerEmail,
      items: [
        { product_name: products[0]!.name, quantity: 2 },
        { product_name: products[1]!.name.toUpperCase(), quantity: 1 }, // names match whatever the capitals
      ],
    });
    expect(reply.result?.isError).toBeFalsy();
    const order = reply.result!.structuredContent as { order_id: number; total: number; lines: { unit_price: number }[] };
    expect(order.order_id).toBe(before + 1);
    expect(order.lines.map((l) => l.unit_price)).toEqual([products[0]!.list_price, products[1]!.list_price]);
    expect(order.total).toBe(2 * products[0]!.list_price + products[1]!.list_price);

    // It really is in the database, lines and all.
    const saved = await asOwner(async (db) =>
      (await db.query(
        "select count(*)::int as lines, sum(quantity * unit_price)::float8 as total from order_items where org_id = $1 and order_id = $2",
        [seededOrg, order.order_id],
      )).rows[0],
    );
    expect(saved).toEqual({ lines: 2, total: order.total });

    // And list_orders finds it on its date. (Not necessarily first: the
    // sample data has orders dated later in December 2026.)
    const day = (reply.result!.structuredContent as { ordered_at: string }).ordered_at;
    const list = await callTool(seeded, "list_orders", { from: day, to: day, limit: 50 });
    expect(list.result!.structuredContent!.orders.map((o: { order_id: number }) => o.order_id)).toContain(order.order_id);
  });

  it("refuses an unknown customer or product with a clear message, and saves nothing", async () => {
    const before = await orderCount();
    const noCustomer = await callTool(seeded, "create_order", {
      customer_email: "nobody@nowhere.test",
      items: [{ product_name: products[0]!.name, quantity: 1 }],
    });
    expect(noCustomer.result?.isError).toBe(true);
    expect(noCustomer.result!.content[0]!.text).toMatch(/No customer.*Nothing was saved/s);

    // The first line is fine, the second isn't: the whole order is refused.
    const noProduct = await callTool(seeded, "create_order", {
      customer_email: customerEmail,
      items: [
        { product_name: products[0]!.name, quantity: 1 },
        { product_name: "Gold-plated stapler", quantity: 1 },
      ],
    });
    expect(noProduct.result?.isError).toBe(true);
    expect(noProduct.result!.content[0]!.text).toMatch(/"Gold-plated stapler"/);
    expect(await orderCount()).toBe(before);
  });

  it("refuses bad input before touching the database", async () => {
    const tries = [
      { customer_email: customerEmail, items: [] }, // no lines
      { customer_email: customerEmail, items: [{ product_name: products[0]!.name, quantity: 0 }] }, // zero
      { customer_email: customerEmail, items: [{ product_name: products[0]!.name, quantity: 2.5 }] }, // not whole
      {
        customer_email: customerEmail,
        items: [
          { product_name: products[0]!.name, quantity: 1 },
          { product_name: products[0]!.name.toLowerCase(), quantity: 1 },
        ],
      }, // same product twice
      { customer_email: "not-an-email", items: [{ product_name: products[0]!.name, quantity: 1 }] },
      { customer_email: customerEmail, items: [{ product_name: products[0]!.name, quantity: 1 }], ordered_at: "2099-01-01" }, // future
    ];
    const before = await orderCount();
    for (const args of tries) {
      const reply = await callTool(seeded, "create_order", args);
      expect(reply.result?.isError ?? Boolean(reply.error), JSON.stringify(args)).toBe(true);
    }
    expect(await orderCount()).toBe(before);
  });

  it("gives each of 5 orders placed at the same moment its own number", async () => {
    const replies = await Promise.all(
      Array.from({ length: 5 }, () =>
        callTool(seeded, "create_order", {
          customer_email: customerEmail,
          items: [{ product_name: products[2]!.name, quantity: 1 }],
          ordered_at: "2026-12-01",
        }),
      ),
    );
    for (const r of replies) expect(r.result?.isError, r.result?.content[0]?.text).toBeFalsy();
    const ids = replies.map((r) => r.result!.structuredContent!.order_id as number);
    expect(new Set(ids).size).toBe(5);
    const sorted = [...ids].sort((a, b) => a - b);
    expect(sorted[4]! - sorted[0]!).toBe(4); // five numbers in a row, no gaps, no clashes
  }, 180_000);

  it("can't use another company's customers: a company with no data gets 'No customer'", async () => {
    const reply = await callTool(empty, "create_order", {
      customer_email: customerEmail, // exists, but in the seeded company
      items: [{ product_name: products[0]!.name, quantity: 1 }],
    });
    expect(reply.result?.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toMatch(/No customer/);
  });
});

describe("forTenant", () => {
  it("undoes everything when the work fails half-way", async () => {
    const before = await orderCount();
    await expect(
      forTenant(env, { orgId: seededOrg, tier: "shared", database: "HYPERDRIVE" }, async (db) => {
        await db.query(
          `insert into orders (org_id, order_id, customer_id, ordered_at)
           select $1, 999999, customer_id, current_date from customers where org_id = $1 limit 1`,
          [seededOrg],
        );
        throw new Error("something went wrong before the lines were saved");
      }),
    ).rejects.toThrow(/couldn't complete this request/); // a safe message, not the original error
    expect(await orderCount()).toBe(before); // the order without lines is gone
  });
});
