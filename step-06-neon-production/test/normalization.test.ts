// The 1NF -> 2NF -> 3NF migrations (002 to 004), checked against the real
// test database. Each test that changes data runs inside a transaction that
// is rolled back, so the tests never affect each other.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { DEMO_ORG, seedCompany } from "../scripts/seed-lib";

// Runs `work`, then undoes everything it changed.
const inRollback = (work: (db: Client) => Promise<void>) =>
  withDb(env, async (db) => {
    await db.query("begin");
    try {
      await work(db);
    } finally {
      await db.query("rollback");
    }
  });

// The message of the error a statement raises (it must raise one).
async function refusal(db: Client, sql: string, params: unknown[] = []) {
  await db.query("savepoint s");
  try {
    await db.query(sql, params);
  } catch (err) {
    await db.query("rollback to savepoint s");
    return (err as Error).message;
  }
  throw new Error(`Expected the database to refuse: ${sql}`);
}

const count = async (db: Client, sql: string) => Number((await db.query<{ n: string }>(sql)).rows[0]!.n);

describe("1NF: one value per cell", () => {
  it("splits the three list cells into one row per product", async () => {
    await withDb(env, async (db) => {
      expect(await count(db, "select count(*) as n from staging.order_lines_1nf where product_name like '%,%'")).toBe(0);
      // 177 rows, 3 of which held two products: 177 - 3 + 6.
      expect(await count(db, "select count(*) as n from staging.order_lines_1nf")).toBe(180);
    });
  });
});

describe("3NF: the five tables of the demo company", () => {
  it("stores each fact once: 4 categories, 11 customers, 12 products, 111 orders, 180 lines", async () => {
    await withDb(env, async (db) => {
      const n = (table: string) => count(db, `select count(*) as n from ${table} where org_id = '${DEMO_ORG}'`);
      expect([await n("categories"), await n("customers"), await n("products"), await n("orders"), await n("order_items")])
        .toEqual([4, 11, 12, 111, 180]);
    });
  });

  it("gives Bilal one city, so the update anomaly can't happen again", async () => {
    const rows = await withDb(env, async (db) =>
      (await db.query("select city from customers where org_id = $1 and email = 'bilal.ahmed@example.pk'", [DEMO_ORG])).rows,
    );
    expect(rows).toEqual([{ city: "Lahore" }]);
  });

  it("keeps the price paid on each line: old bottle sales stay at 1200 after the price rose to 1500", async () => {
    const rows = await withDb(env, async (db) =>
      (await db.query<{ unit_price: string; lines: string }>(
        `select i.unit_price, count(*) as lines
           from order_items i join products p using (org_id, product_id)
          where p.name = 'Steel water bottle' and i.org_id = $1
          group by i.unit_price order by i.unit_price`,
        [DEMO_ORG],
      )).rows,
    );
    expect(rows.map((r) => r.unit_price)).toEqual(["1200.00", "1500.00"]);
    const listPrice = await withDb(env, async (db) =>
      (await db.query("select list_price from products where name = 'Steel water bottle' and org_id = $1", [DEMO_ORG])).rows[0],
    );
    expect(listPrice).toEqual({ list_price: "1500.00" });
  });

  it("can add a product nobody has bought yet (no insert anomaly)", async () => {
    await inRollback(async (db) => {
      await db.query(
        `insert into products (org_id, product_id, category_id, name, list_price)
         select $1, 99, category_id, 'Copper jug', 3000 from categories where org_id = $1 and name = 'Kitchen'`,
        [DEMO_ORG],
      );
      expect(await count(db, `select count(*) as n from products where org_id = '${DEMO_ORG}' and name = 'Copper jug'`)).toBe(1);
      // No fake customer was needed.
      expect(await count(db, `select count(*) as n from customers where org_id = '${DEMO_ORG}'`)).toBe(11);
    });
  });

  it("keeps Mariam when her only order is deleted (no delete anomaly)", async () => {
    await inRollback(async (db) => {
      await db.query("delete from order_items where org_id = $1 and order_id = 1111", [DEMO_ORG]);
      await db.query("delete from orders where org_id = $1 and order_id = 1111", [DEMO_ORG]);
      expect(
        await count(db, `select count(*) as n from customers where org_id = '${DEMO_ORG}' and email = 'mariam.iqbal@example.pk'`),
      ).toBe(1);
    });
  });
});

describe("constraints refuse bad rows, whoever sends them", () => {
  it("refuses a quantity of -3 (CHECK)", async () => {
    await inRollback(async (db) => {
      expect(await refusal(db, "update order_items set quantity = -3 where org_id = $1 and order_id = 1001", [DEMO_ORG]))
        .toMatch(/check constraint/);
    });
  });

  it("refuses an order for a customer who doesn't exist (FOREIGN KEY)", async () => {
    await inRollback(async (db) => {
      expect(await refusal(db, "insert into orders values ($1, 5000, 99, current_date)", [DEMO_ORG])).toMatch(/foreign key/);
    });
  });

  it("refuses a second customer with the same email in one company (UNIQUE)", async () => {
    await inRollback(async (db) => {
      expect(await refusal(db, "insert into customers values ($1, 50, 'Bilal 2', 'bilal.ahmed@example.pk', 'Karachi')", [DEMO_ORG]))
        .toMatch(/unique constraint/);
    });
  });

  it("refuses an order with no date (NOT NULL)", async () => {
    await inRollback(async (db) => {
      expect(await refusal(db, "insert into orders values ($1, 5000, 1, null)", [DEMO_ORG])).toMatch(/not-null/);
    });
  });

  it("refuses to delete a customer who still has orders, so no order is left pointing at nobody", async () => {
    await inRollback(async (db) => {
      expect(await refusal(db, "delete from customers where org_id = $1 and email = 'bilal.ahmed@example.pk'", [DEMO_ORG]))
        .toMatch(/foreign key/);
    });
  });

  it("refuses an order in one company that points at another company's customer", async () => {
    await inRollback(async (db) => {
      // Customer 1 exists in the demo company, but not in "other-company".
      expect(await refusal(db, "insert into orders values ('other-company', 5000, 1, current_date)")).toMatch(/foreign key/);
    });
  });
});

describe("seed: copying the demo data into a signed-in user's company", () => {
  it("copies every table into the new company, and refuses to copy twice", async () => {
    await withDb(env, async (db) => {
      const copied = await seedCompany(db, "org-seed-test");
      expect(copied).toEqual({ categories: 4, customers: 11, products: 12, orders: 111, order_items: 180 });
      await expect(seedCompany(db, "org-seed-test")).rejects.toThrow(/already has sales data/);
      // Clean up, children first because of the foreign keys.
      for (const t of ["order_items", "orders", "products", "customers", "categories"]) {
        await db.query(`delete from ${t} where org_id = 'org-seed-test'`);
      }
    });
  });
});
