// Copies the demo company's sales data into another company (org_id), so a
// signed-in user sees data in their own company. Used by scripts/seed.ts.
import type pg from "pg";

export const DEMO_ORG = "demo-company";

// (Products come with their description but without its embedding: `npm run
// embed` makes that afterwards.)
// The five tables in an order that respects the foreign keys: a row is copied
// only after the row it points to.
const TABLES: Record<string, string[]> = {
  categories: ["category_id", "name"],
  customers: ["customer_id", "name", "email", "city"],
  products: ["product_id", "category_id", "name", "list_price", "description"],
  orders: ["order_id", "customer_id", "ordered_at"],
  order_items: ["order_id", "product_id", "quantity", "unit_price"],
};

// Sets the company for the rest of the current transaction only (the `true`),
// exactly as the Worker's forTenant() does. The tables force row-level
// security (migration 006), so even the owner sees and writes only that
// company's rows, unless its role has BYPASSRLS.
const setCompany = (db: pg.Client, orgId: string) => db.query("select set_config('app.tenant_id', $1, true)", [orgId]);

// Returns how many rows it copied into each table. Runs in one transaction:
// either everything is copied or nothing is.
export async function seedCompany(db: pg.Client, orgId: string): Promise<Record<string, number>> {
  if (!orgId || orgId === DEMO_ORG) throw new Error("Give your own company's id, not the demo company's.");

  const copied: Record<string, number> = {};
  await db.query("begin");
  try {
    await setCompany(db, orgId);
    const existing = await db.query("select 1 from customers where org_id = $1 limit 1", [orgId]);
    if (existing.rowCount) throw new Error(`Company ${orgId} already has sales data, so nothing was copied.`);

    for (const [table, columns] of Object.entries(TABLES)) {
      const cols = columns.join(", ");
      // Read as the demo company, then write as the new one: under row-level
      // security one statement can't do both. Table and column names come
      // from the fixed list above, never from input; the values travel as
      // one JSON parameter ($2), never glued into the SQL text.
      //
      // Postgres turns the rows into JSON text itself (json_agg(...)::text).
      // Letting pg hand back the rows instead would turn each order date into
      // a JavaScript Date at midnight in THIS computer's time zone, and in
      // Pakistan (UTC+5) 1 January would come back as 31 December.
      await setCompany(db, DEMO_ORG);
      const json = (
        await db.query(
          `select coalesce(json_agg(t), '[]')::text as rows
             from (select ${cols} from ${table} where org_id = $1) t`,
          [DEMO_ORG],
        )
      ).rows[0].rows as string;
      await setCompany(db, orgId);
      const result = await db.query(
        `insert into ${table} (org_id, ${cols})
         select $1, ${cols} from json_populate_recordset(null::${table}, $2::json)`,
        [orgId, json],
      );
      copied[table] = result.rowCount ?? 0;
    }
    await db.query("commit");
  } catch (err) {
    await db.query("rollback");
    throw err;
  }
  return copied;
}
