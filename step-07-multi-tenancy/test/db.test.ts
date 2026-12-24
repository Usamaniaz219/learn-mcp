// The Worker reaches Neon through src/db.ts. These run inside the Workers
// runtime against the real test database (see test/global-setup.ts).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";

describe("Neon connection", () => {
  it("connects and runs a query", async () => {
    const answer = await withDb(env, "HYPERDRIVE", async (db) => (await db.query<{ n: number }>("select 1 + 1 as n")).rows[0]!.n);
    expect(answer).toBe(2);
  });

  it("finds the schema_migrations table the migration runner made", async () => {
    const rows = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'schema_migrations'
          order by ordinal_position`,
      )).rows,
    );
    expect(rows.map((r) => r.column_name)).toEqual(["name", "applied_at"]);
  });

  it("passes a value as a parameter, never as part of the SQL text", async () => {
    // A name with a quote would break SQL built by gluing strings together.
    // As $1 it is just data.
    const name = "O'Brien'; drop table schema_migrations; --";
    const echoed = await withDb(env, "HYPERDRIVE", async (db) => (await db.query<{ v: string }>("select $1::text as v", [name])).rows[0]!.v);
    expect(echoed).toBe(name);
  });

  it("closes the connection and passes the error on when a query fails", async () => {
    await expect(withDb(env, "HYPERDRIVE", (db) => db.query("select * from no_such_table"))).rejects.toThrow(/no_such_table/);
    // The next request still works: nothing was left broken.
    const ok = await withDb(env, "HYPERDRIVE", async (db) => (await db.query("select 1")).rowCount);
    expect(ok).toBe(1);
  });

  it("loads Stockroom's flat spreadsheet into staging.flat_sales (migration 001)", async () => {
    const row = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query<{ lines: string; orders: string; bilal_cities: string }>(
        `select count(*) as lines,
                count(distinct order_no) as orders,
                count(distinct customer_city) filter (where customer_email = 'bilal.ahmed@example.pk') as bilal_cities
           from staging.flat_sales`,
      )).rows[0]!,
    );
    // Counts come back from Postgres as text, because they can exceed JS numbers.
    expect(row).toEqual({ lines: "177", orders: "111", bilal_cities: "2" });
  });
});
