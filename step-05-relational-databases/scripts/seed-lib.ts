// Copies the demo company's sales data into another company (org_id), so a
// signed-in user sees data in their own company. Used by scripts/seed.ts.
import type pg from "pg";

export const DEMO_ORG = "demo-company";

// The five tables in an order that respects the foreign keys: a row is copied
// only after the row it points to.
const TABLES: Record<string, string[]> = {
  categories: ["category_id", "name"],
  customers: ["customer_id", "name", "email", "city"],
  products: ["product_id", "category_id", "name", "list_price"],
  orders: ["order_id", "customer_id", "ordered_at"],
  order_items: ["order_id", "product_id", "quantity", "unit_price"],
};

// Returns how many rows it copied into each table. Runs in one transaction:
// either everything is copied or nothing is.
export async function seedCompany(db: pg.Client, orgId: string): Promise<Record<string, number>> {
  if (!orgId || orgId === DEMO_ORG) throw new Error("Give your own company's id, not the demo company's.");

  const existing = await db.query("select 1 from customers where org_id = $1 limit 1", [orgId]);
  if (existing.rowCount) throw new Error(`Company ${orgId} already has sales data, so nothing was copied.`);

  const copied: Record<string, number> = {};
  await db.query("begin");
  try {
    for (const [table, columns] of Object.entries(TABLES)) {
      const cols = columns.join(", ");
      // $1 is the new company, $2 the demo company: both are parameters,
      // never glued into the SQL text. Table and column names come from the
      // fixed list above, never from input.
      const result = await db.query(
        `insert into ${table} (org_id, ${cols}) select $1, ${cols} from ${table} where org_id = $2`,
        [orgId, DEMO_ORG],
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
