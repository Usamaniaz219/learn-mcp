// The Worker's database role (migration 005). These tests connect exactly as
// the Worker does, through the HYPERDRIVE binding, and ask Postgres what that
// role is allowed to do.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";

const SALES_TABLES = ["categories", "customers", "products", "orders", "order_items"];

describe("the server's database role", () => {
  it("connects as stockroom_app, not as the owner", async () => {
    const user = await withDb(env, "HYPERDRIVE", async (db) => (await db.query<{ u: string }>("select current_user as u")).rows[0]!.u);
    expect(user).toBe("stockroom_app");
  });

  it("can't skip row-level security (rolbypassrls is false) and isn't a superuser", async () => {
    const role = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query<{ rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
        "select rolbypassrls, rolsuper, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user",
      )).rows[0]!,
    );
    // A role made in the Neon website would fail here: it joins
    // neon_superuser and gets BYPASSRLS.
    expect(role).toEqual({ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false });
  });

  it("isn't a member of any other role (so it can't pick up neon_superuser's rights)", async () => {
    const roles = await withDb(env, "HYPERDRIVE", async (db) =>
      (await db.query<{ rolname: string }>(
        `select r.rolname from pg_auth_members m join pg_roles r on r.oid = m.roleid
          where m.member = (select oid from pg_roles where rolname = current_user)`,
      )).rows,
    );
    expect(roles).toEqual([]);
  });

  it("can read and write rows in every sales table, but not TRUNCATE them", async () => {
    for (const table of SALES_TABLES) {
      const rights = await withDb(env, "HYPERDRIVE", async (db) =>
        (await db.query<Record<string, boolean>>(
          `select has_table_privilege(current_user, $1, 'select')   as "select",
                  has_table_privilege(current_user, $1, 'insert')   as "insert",
                  has_table_privilege(current_user, $1, 'update')   as "update",
                  has_table_privilege(current_user, $1, 'delete')   as "delete",
                  has_table_privilege(current_user, $1, 'truncate') as "truncate"`,
          [`public.${table}`],
        )).rows[0]!,
      );
      expect(rights, table).toEqual({ select: true, insert: true, update: true, delete: true, truncate: false });
    }
  });

  it("can't change the schema", async () => {
    await expect(withDb(env, "HYPERDRIVE", (db) => db.query("create table sneaky (id int)"))).rejects.toThrow(/permission denied/);
    await expect(withDb(env, "HYPERDRIVE", (db) => db.query("alter table orders add column sneaky int"))).rejects.toThrow(/owner/);
    await expect(withDb(env, "HYPERDRIVE", (db) => db.query("drop table order_items"))).rejects.toThrow(/owner/);
  });

  it("can only read the step 5 staging tables", async () => {
    await expect(withDb(env, "HYPERDRIVE", (db) => db.query("select count(*) from staging.flat_sales"))).resolves.toBeTruthy();
    await expect(withDb(env, "HYPERDRIVE", (db) => db.query("delete from staging.flat_sales"))).rejects.toThrow(/permission denied/);
  });
});
