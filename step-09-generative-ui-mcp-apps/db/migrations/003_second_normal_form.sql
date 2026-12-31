-- 003: SECOND NORMAL FORM (2NF): every column depends on the WHOLE key.
--
-- After 1NF a row is one order line, and its key has two parts:
-- (order_no, product_name). Ask of each other column: "to know it, do I need
-- the order, the product, or both?"
--   * order_date, customer_name, customer_email, customer_city: only the ORDER.
--   * category: only the PRODUCT.
--   * quantity, unit_price: BOTH (this product, in this order).
-- Breaks it: the columns that need only half of the key. They repeat on every
-- line of the same order (or every sale of the same product).
-- Fix: move each half-key fact to a table keyed by that half.

-- One row per order.
create table staging.orders_2nf (
  order_no       integer primary key,
  order_date     date    not null,
  customer_name  text    not null,
  customer_email text    not null,
  customer_city  text    not null
);

-- One row per product.
create table staging.products_2nf (
  product_name text          primary key,
  category     text          not null,
  list_price   numeric(10,2) not null  -- the catalog price TODAY (its latest price)
);

-- One row per order line: only what needs BOTH halves of the key.
create table staging.order_items_2nf (
  order_no     integer       not null references staging.orders_2nf,
  product_name text          not null references staging.products_2nf,
  quantity     integer       not null check (quantity > 0),
  unit_price   numeric(10,2) not null,  -- a copy on purpose: the price PAID
  primary key (order_no, product_name)
);

-- All lines of one order carry the same order facts, so any line will do.
insert into staging.orders_2nf
select distinct on (order_no) order_no, order_date, customer_name, customer_email, customer_city
from staging.order_lines_1nf
order by order_no;

-- The latest price each product sold at is its catalog price now.
insert into staging.products_2nf
select distinct on (product_name) product_name, category, unit_price
from staging.order_lines_1nf
order by product_name, order_date desc;

insert into staging.order_items_2nf
select order_no, product_name, quantity, unit_price
from staging.order_lines_1nf;
