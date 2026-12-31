// The fixed SQL behind list_orders and get_sales_summary (step 6).
//
// Same rules as src/sales.ts: the model never writes SQL, every value is a
// parameter ($1, $2, ...), and every query filters on org_id = $1, the
// caller's company from the verified token.
//
// Both tools return SMALL results, so they fit in the model's context:
// list_orders returns one page at a time, get_sales_summary returns totals
// per group instead of rows.
import type { TenantContext } from "./tenant";

// ---- list_orders ------------------------------------------------------------
//
// Newest orders first: by date, then by order number. Cursor paging (also
// called keyset paging): the cursor is the date and number of the last order
// on the page, and the next page asks for orders that come AFTER it in this
// order. Unlike "skip the first 40 rows" (OFFSET), a new order arriving
// between two pages can't make a row show twice or be skipped.
//
//   $1 org   $2 from date   $3 to date   $4 customer email   $5 product name
//   $6 cursor date   $7 cursor order number   $8 how many rows to fetch
// A null filter means "no filter". Names and emails match without regard to
// capital letters.
export const LIST_ORDERS_SQL = `
  select o.order_id,
         to_char(o.ordered_at, 'YYYY-MM-DD') as ordered_at,
         cu.name  as customer,
         cu.email as customer_email,
         count(*)::int                           as lines,
         sum(i.quantity)::int                    as units,
         sum(i.quantity * i.unit_price)::float8  as total
    from orders o
    join customers cu  on cu.org_id = o.org_id and cu.customer_id = o.customer_id
    join order_items i on i.org_id = o.org_id  and i.order_id = o.order_id
   where o.org_id = $1
     and ($2::date is null or o.ordered_at >= $2::date)
     and ($3::date is null or o.ordered_at <= $3::date)
     and ($4::text is null or lower(cu.email) = lower($4::text))
     and ($5::text is null or exists (
           select 1
             from order_items i2
             join products p on p.org_id = i2.org_id and p.product_id = i2.product_id
            where i2.org_id = o.org_id and i2.order_id = o.order_id
              and lower(p.name) = lower($5::text)))
     and ($6::date is null or (o.ordered_at, o.order_id) < ($6::date, $7::int))
   group by o.org_id, o.order_id, o.ordered_at, cu.name, cu.email
   order by o.ordered_at desc, o.order_id desc
   limit $8`;

export interface OrderRow {
  order_id: number;
  ordered_at: string;
  customer: string;
  customer_email: string;
  lines: number;
  units: number;
  total: number;
}

// A cursor is the last row's date and order number, packed into one short
// string the model passes back unchanged. base64url keeps it opaque, so the
// model treats it as a token rather than something to edit.
//
// It also carries the company and user it was made for, and is refused for
// anyone else (book 18.12): it marks a place in ONE person's list. It isn't
// signed, and doesn't need to be: a made-up cursor only moves the starting
// point, and the query still returns the caller's own company's rows.
export interface Cursor {
  date: string;
  orderId: number;
}

type CursorOwner = Pick<TenantContext, "orgId" | "userId">;

export function encodeCursor(owner: CursorOwner, row: Pick<OrderRow, "ordered_at" | "order_id">): string {
  return btoa(JSON.stringify([owner.orgId, owner.userId, row.ordered_at, row.order_id])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Returns null for anything that isn't a cursor made for this same person and company.
export function decodeCursor(owner: CursorOwner, cursor: string): Cursor | null {
  try {
    const json = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const value: unknown = JSON.parse(json);
    if (
      Array.isArray(value) &&
      value.length === 4 &&
      value[0] === owner.orgId &&
      value[1] === owner.userId &&
      typeof value[2] === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value[2]) &&
      Number.isInteger(value[3]) &&
      value[3] > 0
    ) {
      return { date: value[2], orderId: value[3] };
    }
  } catch {
    // Not base64 or not JSON: fall through.
  }
  return null;
}

// ---- get_sales_summary -------------------------------------------------------
//
// Totals per month, product or customer. Each grouping is its own complete,
// reviewed query; the model picks one by name and never changes the SQL.
//   $1 org   $2 from date   $3 to date   $4 how many groups (top N)
// Revenue is quantity x the price PAID (order_items.unit_price), as in step 5.
const SUMMARY_FROM = `
    from orders o
    join order_items i on i.org_id = o.org_id and i.order_id = o.order_id`;

const SUMMARY_WHERE = `
   where o.org_id = $1
     and ($2::date is null or o.ordered_at >= $2::date)
     and ($3::date is null or o.ordered_at <= $3::date)`;

const SUMMARY_COLUMNS = `
         sum(i.quantity * i.unit_price)::float8 as revenue,
         count(distinct o.order_id)::int        as orders,
         sum(i.quantity)::int                   as units`;

export const SUMMARIES = {
  month: {
    about: "one row per month, oldest first (the latest months when there are more than top)",
    // Newest first inside, so the limit keeps the LATEST months, then turned
    // round for the chart. With the limit on oldest-first rows, the thirteenth
    // month of sales would never have been shown.
    sql: `
  select * from (
  select to_char(o.ordered_at, 'YYYY-MM') as month,${SUMMARY_COLUMNS}
  ${SUMMARY_FROM}
  ${SUMMARY_WHERE}
   group by 1
   order by 1 desc
   limit $4) latest
   order by month`,
  },
  product: {
    about: "one row per product, highest revenue first",
    sql: `
  select p.name as product,${SUMMARY_COLUMNS}
  ${SUMMARY_FROM}
    join products p on p.org_id = i.org_id and p.product_id = i.product_id
  ${SUMMARY_WHERE}
   group by p.product_id, p.name
   order by revenue desc, product
   limit $4`,
  },
  customer: {
    about: "one row per customer, highest revenue first",
    sql: `
  select cu.name as customer, cu.email as customer_email,${SUMMARY_COLUMNS}
  ${SUMMARY_FROM}
    join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  ${SUMMARY_WHERE}
   group by cu.customer_id, cu.name, cu.email
   order by revenue desc, customer
   limit $4`,
  },
} as const;

export type SummaryGroup = keyof typeof SUMMARIES;
export const SUMMARY_GROUPS = Object.keys(SUMMARIES) as [SummaryGroup, ...SummaryGroup[]];

// The grand total for the same company and dates, so the model knows the
// whole picture even when only the top few groups are listed.
//   $1 org   $2 from date   $3 to date
export const SUMMARY_TOTAL_SQL = `
  select coalesce(sum(i.quantity * i.unit_price), 0)::float8 as revenue,
         count(distinct o.order_id)::int                     as orders,
         coalesce(sum(i.quantity), 0)::int                   as units
  ${SUMMARY_FROM}
  ${SUMMARY_WHERE}`;
