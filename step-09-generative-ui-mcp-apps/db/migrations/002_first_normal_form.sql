-- 002: FIRST NORMAL FORM (1NF): one value per cell.
--
-- Rule: every cell holds ONE value, and there are no repeating groups.
-- Breaks it: product_name on three rows of staging.flat_sales holds a list,
--   "Clay mug, Spice jar set" (orders 1031, 1058 and 1087). Those rows have
--   no price, and their quantity (3) can't say how many of EACH product.
-- Fix: a new table with one row per product per order. Its key is the pair
--   (order_no, product_name), so one order can't list the same product twice.
--
-- Two gaps the list left had to be filled, and are written down here:
--   * Price: the product's price on other rows of the sheet on or before that
--     day (each of these products had one price all year).
--   * Quantity: the cell said 3 for two products. We split it 2 + 1, in the
--     order they were listed. An assumption to confirm with Stockroom: a list
--     in a cell loses facts that can't be recovered.

create table staging.order_lines_1nf (
  order_no       integer       not null,
  order_date     date          not null,
  customer_name  text          not null,
  customer_email text          not null,
  customer_city  text          not null,
  product_name   text          not null,  -- now always ONE product
  category       text          not null,
  unit_price     numeric(10,2) not null,
  quantity       integer       not null check (quantity > 0),
  primary key (order_no, product_name)
);

-- Rows that already had one product: copied as they are.
insert into staging.order_lines_1nf
select order_no, order_date, customer_name, customer_email, customer_city,
       product_name, category, unit_price, quantity
from staging.flat_sales
where product_name not like '%,%';

-- Rows with a list: one row per listed product.
insert into staging.order_lines_1nf
select f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(p.name) as product_name,
       f.category,
       (select max(o.unit_price)
          from staging.flat_sales o
         where o.product_name = trim(p.name) and o.order_date <= f.order_date) as unit_price,
       -- Split the total: 3 over two products gives 2 and 1.
       f.quantity / p.n_items + case when p.pos <= f.quantity % p.n_items then 1 else 0 end as quantity
from staging.flat_sales f
cross join lateral (
  select name, pos, count(*) over () as n_items
  from unnest(string_to_array(f.product_name, ',')) with ordinality as t(name, pos)
) p
where f.product_name like '%,%';
