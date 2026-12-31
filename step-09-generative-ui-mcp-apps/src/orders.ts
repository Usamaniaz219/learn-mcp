// create_order (step 6): the first tool that WRITES business data.
//
// Everything happens in one transaction (src/db.ts forTenant), so the
// order and all its lines are saved together, or nothing is. Every value is a
// parameter; the company ($1) comes from the verified token.
import type { Client } from "pg";
import { UserFacingError } from "./db";

// How long one create_order may wait for another to finish (see step 1 below).
const LOCK_WAIT_MS = 15_000;

export interface NewOrder {
  customer_email: string;
  items: { product_name: string; quantity: number }[];
  ordered_at?: string;
}

export interface SavedOrder {
  order_id: number;
  ordered_at: string;
  customer: string;
  customer_email: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}

// The lists behind the order form (step 9): the company's customers and
// products with today's price. One row more than the form shows, to learn
// whether some are left out.
export const FORM_ROWS = 200;
export const FORM_CUSTOMERS_SQL = "select name, email from customers where org_id = $1 order by lower(name), email limit $2";
export const FORM_PRODUCTS_SQL = "select name, list_price::float8 as price from products where org_id = $1 order by lower(name) limit $2";

export async function orderFormLists(db: Client, orgId: string) {
  const customers = (await db.query<{ name: string; email: string }>(FORM_CUSTOMERS_SQL, [orgId, FORM_ROWS + 1])).rows;
  const products = (await db.query<{ name: string; price: number }>(FORM_PRODUCTS_SQL, [orgId, FORM_ROWS + 1])).rows;
  return {
    customers: customers.slice(0, FORM_ROWS),
    products: products.slice(0, FORM_ROWS),
    more_customers: customers.length > FORM_ROWS,
    more_products: products.length > FORM_ROWS,
  };
}

// A problem the caller can fix (an unknown customer or product). Thrown inside
// the transaction so it rolls back, then turned into a clear tool error.
export class OrderProblem extends UserFacingError {}

export async function createOrder(db: Client, orgId: string, order: NewOrder): Promise<SavedOrder> {
  // 1. Only one create_order per company at a time picks the next order
  //    number, so two calls at once can't both take the same one. The lock
  //    is released by COMMIT or ROLLBACK. Other companies don't wait.
  //    Waiting for that lock may take longer than one normal query when
  //    several orders arrive together, so it gets 15 seconds, not 3.
  //    (pg reads query_timeout per query, though its types don't list it.)
  const lockQuery = {
    text: "select pg_advisory_xact_lock(hashtext('stockroom:new-order:' || $1))",
    values: [orgId],
    query_timeout: LOCK_WAIT_MS,
  };
  await db.query(lockQuery);

  // 2. The customer, by email, in this company only.
  const customer = (
    await db.query<{ customer_id: number; name: string; email: string }>(
      "select customer_id, name, email from customers where org_id = $1 and lower(email) = lower($2)",
      [orgId, order.customer_email],
    )
  ).rows[0];
  if (!customer) {
    throw new OrderProblem(
      `No customer with the email ${order.customer_email}. Check the spelling, or use list_orders or answer_business_question to see your customers.`,
    );
  }

  // 3. The products, by name, in this company only, with TODAY's list price.
  const wanted = order.items.map((i) => i.product_name.toLowerCase());
  const products = (
    await db.query<{ product_id: number; name: string; list_price: string }>(
      "select product_id, name, list_price from products where org_id = $1 and lower(name) = any($2::text[])",
      [orgId, wanted],
    )
  ).rows;
  const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
  const missing = order.items.filter((i) => !byName.has(i.product_name.toLowerCase())).map((i) => i.product_name);
  if (missing.length > 0) {
    throw new OrderProblem(
      `No product named ${missing.map((m) => `"${m}"`).join(", ")} in your catalog. Use get_sales_summary with group_by "product" to see product names.`,
    );
  }

  // 4. The next order number for this company.
  const orderId = (
    await db.query<{ next: number }>("select coalesce(max(order_id), 0) + 1 as next from orders where org_id = $1", [orgId])
  ).rows[0]!.next;

  // 5. The order, then its lines. unit_price is a COPY of today's list_price,
  //    on purpose (step 5): a later price change must not rewrite this order.
  const orderedAt = (
    await db.query<{ ordered_at: string }>(
      `insert into orders (org_id, order_id, customer_id, ordered_at)
       values ($1, $2, $3, coalesce($4::date, current_date))
       returning to_char(ordered_at, 'YYYY-MM-DD') as ordered_at`,
      [orgId, orderId, customer.customer_id, order.ordered_at ?? null],
    )
  ).rows[0]!.ordered_at;

  const lines = order.items.map((i) => {
    const p = byName.get(i.product_name.toLowerCase())!;
    return { product_id: p.product_id, product: p.name, quantity: i.quantity, unit_price: Number(p.list_price) };
  });
  await db.query(
    `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
     select $1, $2, l.product_id, l.quantity, p.list_price
       from unnest($3::int[], $4::int[]) as l(product_id, quantity)
       join products p on p.org_id = $1 and p.product_id = l.product_id`,
    [orgId, orderId, lines.map((l) => l.product_id), lines.map((l) => l.quantity)],
  );

  const saved = lines.map(({ product, quantity, unit_price }) => ({
    product,
    quantity,
    unit_price,
    line_total: Math.round(quantity * unit_price * 100) / 100,
  }));
  return {
    order_id: orderId,
    ordered_at: orderedAt,
    customer: customer.name,
    customer_email: customer.email,
    lines: saved,
    total: Math.round(saved.reduce((s, l) => s + l.line_total, 0) * 100) / 100,
  };
}
