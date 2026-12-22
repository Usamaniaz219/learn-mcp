-- 004: THIRD NORMAL FORM (3NF): no column depends on another non-key column.
--
-- Breaks it, in staging.orders_2nf: customer_name and customer_city depend on
--   the CUSTOMER (customer_email), not on the order. That is why Bilal still
--   has two cities: his city is stored once per order.
-- Breaks it, in staging.products_2nf: the category's name is a fact about the
--   category, typed again on every product in it.
-- Fix: customers and categories get their own tables; orders and products
--   keep only a pointer (a foreign key).
--
-- These are the real tables, in the public schema. Every row belongs to a
-- company: org_id, the company id from step 4's sign-in (Better Auth's
-- organization id). org_id is part of every primary key and every foreign
-- key, so no row can ever point at another company's row.
--
-- The sample data goes into a demo company, 'demo-company'.
-- scripts/seed.ts copies it into your own company.

create table categories (
  org_id      text    not null,
  category_id integer not null,
  name        text    not null check (name <> ''),
  primary key (org_id, category_id),
  unique (org_id, name)                      -- no two categories with one name
);

create table customers (
  org_id      text    not null,
  customer_id integer not null,
  name        text    not null check (name <> ''),
  email       text    not null check (email like '%_@_%'),
  city        text    not null,
  primary key (org_id, customer_id),
  unique (org_id, email)                     -- one customer per email, per company
);

create table products (
  org_id      text          not null,
  product_id  integer       not null,
  category_id integer       not null,
  name        text          not null check (name <> ''),
  list_price  numeric(10,2) not null check (list_price > 0),  -- today's price
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references categories
);

create table orders (
  org_id      text    not null,
  order_id    integer not null,
  customer_id integer not null,
  ordered_at  date    not null,
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references customers
);

create table order_items (
  org_id     text          not null,
  order_id   integer       not null,
  product_id integer       not null,
  quantity   integer       not null check (quantity > 0),
  -- A COPY ON PURPOSE: the price this customer paid on the day. It breaks 3NF
  -- deliberately, because a later catalog price change must not rewrite old
  -- invoices. (The steel water bottle went from 1200 to 1500 in October.)
  unit_price numeric(10,2) not null check (unit_price > 0),
  primary key (org_id, order_id, product_id),
  foreign key (org_id, order_id)   references orders,
  foreign key (org_id, product_id) references products
);

-- The foreign keys use the default rule, NO ACTION: deleting a customer who
-- still has orders is refused, so no order ever points at a missing customer.

-- ---- Load the demo company ------------------------------------------------

insert into categories (org_id, category_id, name)
select 'demo-company', row_number() over (order by category), category
from (select distinct category from staging.products_2nf) c;

-- Normalizing exposed a contradiction the flat sheet hid: two cities for one
-- customer. A database can't guess which is true; the client decides.
-- Stockroom confirmed that Bilal Ahmed moved to Lahore in July 2026, so his
-- one customer row says Lahore. Everyone else had a single city.
insert into customers (org_id, customer_id, name, email, city)
select 'demo-company',
       row_number() over (order by min(order_no)),
       min(customer_name),
       customer_email,
       case when customer_email = 'bilal.ahmed@example.pk' then 'Lahore'
            else min(customer_city) end
from staging.orders_2nf
group by customer_email;

insert into products (org_id, product_id, category_id, name, list_price)
select 'demo-company', row_number() over (order by p.product_name), c.category_id, p.product_name, p.list_price
from staging.products_2nf p
join categories c on c.org_id = 'demo-company' and c.name = p.category;

insert into orders (org_id, order_id, customer_id, ordered_at)
select 'demo-company', o.order_no, c.customer_id, o.order_date
from staging.orders_2nf o
join customers c on c.org_id = 'demo-company' and c.email = o.customer_email;

insert into order_items (org_id, order_id, product_id, quantity, unit_price)
select 'demo-company', i.order_no, p.product_id, i.quantity, i.unit_price
from staging.order_items_2nf i
join products p on p.org_id = 'demo-company' and p.name = i.product_name;
