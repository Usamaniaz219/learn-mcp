-- After migration 003 (2NF). Predict first, then run:
--   npm run db:query -- db/queries/2nf.sql

-- How many rows in each new table? (Orders, products, lines.)
select 'orders_2nf' as table_name, count(*) as rows from staging.orders_2nf
union all select 'products_2nf', count(*) from staging.products_2nf
union all select 'order_items_2nf', count(*) from staging.order_items_2nf;

-- The steel water bottle's category is now stored ONCE, not on every sale.
select * from staging.products_2nf where product_name = 'Steel water bottle';

-- But Bilal still has two cities: his city sits on each ORDER row.
-- That is the problem 3NF fixes.
select customer_city, count(*) as orders
from staging.orders_2nf
where customer_email = 'bilal.ahmed@example.pk'
group by customer_city;
