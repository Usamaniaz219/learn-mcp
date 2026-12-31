// The fixed, reviewed SQL behind the sales tools.
//
// The model never writes SQL. It picks a question NAME from this list (an
// enum in the tool's input schema), and the server runs the query written
// here. Every value goes in as a parameter ($1, $2, ...), never glued into
// the SQL text:
//   $1 = the caller's company (org_id), taken from the verified token
//   $2 = an optional month, "YYYY-MM" (checked by Zod), or null for all time
//   $3 = how many rows to return, 1 to 20
// Every query filters on org_id = $1, so a company only ever sees its own rows.

// Money is numeric in Postgres (exact); ::float8 turns totals into plain JSON
// numbers. Revenue is always quantity x the price PAID (order_items.unit_price).
const LINE_REVENUE = "i.quantity * i.unit_price";
const IN_MONTH = "($2::text is null or to_char(o.ordered_at, 'YYYY-MM') = $2)";

export const QUESTIONS = {
  monthly_revenue: {
    about: "Revenue and number of orders for each month (ignores month and limit).",
    sql: `
      select to_char(o.ordered_at, 'YYYY-MM') as month,
             count(distinct o.order_id)::int as orders,
             sum(${LINE_REVENUE})::float8 as revenue
        from orders o
        join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1
       group by 1
       order by 1`,
  },
  top_products: {
    about: "Products ranked by revenue, optionally in one month.",
    sql: `
      select p.name as product, c.name as category,
             sum(i.quantity)::int as units, sum(${LINE_REVENUE})::float8 as revenue
        from order_items i
        join orders o     on o.org_id = i.org_id and o.order_id = i.order_id
        join products p   on p.org_id = i.org_id and p.product_id = i.product_id
        join categories c on c.org_id = p.org_id and c.category_id = p.category_id
       where i.org_id = $1 and ${IN_MONTH}
       group by p.name, c.name
       order by revenue desc, product
       limit $3`,
  },
  best_customers: {
    about: "Customers ranked by how much they spent, optionally in one month ('who bought the most last month?').",
    sql: `
      select cu.name as customer, cu.city,
             count(distinct o.order_id)::int as orders, sum(${LINE_REVENUE})::float8 as spent
        from orders o
        join customers cu  on cu.org_id = o.org_id and cu.customer_id = o.customer_id
        join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1 and ${IN_MONTH}
       group by cu.name, cu.city
       order by spent desc, customer
       limit $3`,
  },
  revenue_by_category: {
    about: "Revenue for each product category, optionally in one month.",
    sql: `
      select c.name as category, sum(i.quantity)::int as units, sum(${LINE_REVENUE})::float8 as revenue
        from order_items i
        join orders o     on o.org_id = i.org_id and o.order_id = i.order_id
        join products p   on p.org_id = i.org_id and p.product_id = i.product_id
        join categories c on c.org_id = p.org_id and c.category_id = p.category_id
       where i.org_id = $1 and ${IN_MONTH}
       group by c.name
       order by revenue desc`,
  },
  revenue_by_city: {
    about: "Revenue by the customer's city, optionally in one month.",
    sql: `
      select cu.city, count(distinct cu.customer_id)::int as customers, sum(${LINE_REVENUE})::float8 as revenue
        from orders o
        join customers cu  on cu.org_id = o.org_id and cu.customer_id = o.customer_id
        join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1 and ${IN_MONTH}
       group by cu.city
       order by revenue desc`,
  },
  average_order_value: {
    about: "Number of orders, total revenue and the average order value, optionally in one month.",
    sql: `
      select count(*)::int as orders,
             coalesce(sum(total), 0)::float8 as revenue,
             coalesce(round(avg(total), 2), 0)::float8 as average_order_value
        from (select o.order_id, sum(${LINE_REVENUE}) as total
                from orders o
                join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
               where o.org_id = $1 and ${IN_MONTH}
               group by o.order_id) t`,
  },
  repeat_customers: {
    about: "Customers who ordered more than once, with their order count and first and last order dates.",
    sql: `
      select cu.name as customer, count(*)::int as orders,
             to_char(min(o.ordered_at), 'YYYY-MM-DD') as first_order,
             to_char(max(o.ordered_at), 'YYYY-MM-DD') as last_order
        from orders o
        join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
       where o.org_id = $1
       group by cu.name
      having count(*) > 1
       order by orders desc, customer
       limit $3`,
  },
  inactive_customers: {
    about: "Customers with no order in the given month (or with no orders at all, if no month is given).",
    sql: `
      select cu.name as customer, cu.city,
             (select to_char(max(o2.ordered_at), 'YYYY-MM-DD') from orders o2
               where o2.org_id = cu.org_id and o2.customer_id = cu.customer_id) as last_order
        from customers cu
       where cu.org_id = $1
         and not exists (select 1 from orders o
                          where o.org_id = cu.org_id and o.customer_id = cu.customer_id and ${IN_MONTH})
       order by customer
       limit $3`,
  },
  slow_products: {
    about: "Products that sold the fewest units, including ones never sold, optionally in one month.",
    sql: `
      select p.name as product, p.list_price::float8 as list_price,
             coalesce(sum(i.quantity) filter (where o.order_id is not null), 0)::int as units
        from products p
        left join order_items i on i.org_id = p.org_id and i.product_id = p.product_id
        left join orders o      on o.org_id = i.org_id and o.order_id = i.order_id and ${IN_MONTH}
       where p.org_id = $1
       group by p.name, p.list_price
       order by units, product
       limit $3`,
  },
  price_changes: {
    about: "Products sold at a price different from today's list price: the price paid is kept on each order line on purpose.",
    sql: `
      select p.name as product, i.unit_price::float8 as price_paid, p.list_price::float8 as price_today,
             count(*)::int as lines,
             to_char(min(o.ordered_at), 'YYYY-MM-DD') as first_sold, to_char(max(o.ordered_at), 'YYYY-MM-DD') as last_sold
        from order_items i
        join orders o   on o.org_id = i.org_id and o.order_id = i.order_id
        join products p on p.org_id = i.org_id and p.product_id = i.product_id
       where i.org_id = $1 and i.unit_price <> p.list_price
       group by p.name, i.unit_price, p.list_price
       order by product`,
  },
} as const;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

// ---- describe_schema --------------------------------------------------------

// The five business tables. The model sees their shape, never sample rows.
export const BUSINESS_TABLES = ["categories", "customers", "products", "orders", "order_items"];

export const SCHEMA_COLUMNS_SQL = `
  select table_name, column_name,
         -- A type from an extension shows as USER-DEFINED; give its real name (vector).
         case data_type when 'USER-DEFINED' then udt_name else data_type end as data_type,
         is_nullable = 'NO' as required
    from information_schema.columns
   where table_schema = 'public' and table_name = any($1)
   order by table_name, ordinal_position`;

// Primary keys, foreign keys, UNIQUE and CHECK rules, read from Postgres's own
// catalog, so the answer always matches the live database.
export const SCHEMA_CONSTRAINTS_SQL = `
  select c.conrelid::regclass::text as table_name,
         c.contype as kind,
         pg_get_constraintdef(c.oid) as definition
    from pg_constraint c
   where c.connamespace = 'public'::regnamespace
     and c.conrelid::regclass::text = any($1)
   order by table_name, kind, definition`;

// ---- compare_designs --------------------------------------------------------
// The same question asked of the old flat spreadsheet (staging.flat_sales,
// Stockroom's original sample file, the same for every company) and of the
// normalized tables of the caller's company.

export const COMPARISONS = {
  revenue_by_city: {
    about: "Revenue per city. The flat sheet splits a customer who moved across two cities.",
    flat: `
      select customer_city as city, sum(unit_price * quantity)::float8 as revenue
        from staging.flat_sales group by 1 order by revenue desc`,
    normalized: QUESTIONS.revenue_by_city.sql,
  },
  customer_cities: {
    about: "Each customer's city. The flat sheet gives some customers more than one.",
    flat: `
      select customer_name as customer, string_agg(distinct customer_city, ', ') as cities,
             count(distinct customer_city)::int as city_count
        from staging.flat_sales group by 1 order by city_count desc, customer`,
    normalized: `
      select name as customer, city as cities, 1 as city_count
        from customers where org_id = $1 order by customer`,
  },
  total_revenue: {
    about: "Total revenue. The flat sheet can't price rows that list several products in one cell.",
    flat: `
      select count(*)::int as lines,
             count(*) filter (where unit_price is null)::int as lines_without_price,
             coalesce(sum(unit_price * quantity), 0)::float8 as revenue
        from staging.flat_sales`,
    normalized: `
      select count(*)::int as lines, 0 as lines_without_price,
             coalesce(sum(quantity * unit_price), 0)::float8 as revenue
        from order_items where org_id = $1`,
  },
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

// Anomalies the flat sheet holds, found by query, reported with every comparison.
export const FLAT_ANOMALIES_SQL = `
  select
    (select count(*) from (select customer_email from staging.flat_sales
                            group by 1 having count(distinct customer_city) > 1) t)::int as customers_with_two_cities,
    (select count(*) from staging.flat_sales where product_name like '%,%')::int as cells_with_several_products,
    (select count(*) from staging.flat_sales where unit_price is null)::int as lines_without_price`;

// Runs one of the fixed queries above with only the parameters it uses
// (Postgres refuses a parameter that the SQL never mentions), renumbered in
// order. The SQL text itself never contains a value.
export function bind(sql: string, values: { org: string; month: string | null; limit: number }) {
  const all = [values.org, values.month, values.limit];
  const used = [...new Set([...sql.matchAll(/\$(\d)/g)].map((m) => Number(m[1])))].sort();
  const text = sql.replace(/\$(\d)/g, (_, n: string) => `$${used.indexOf(Number(n)) + 1}`);
  return { text, values: used.map((n) => all[n - 1]) };
}
