-- After migration 002 (1NF). Predict first, then run:
--   npm run db:query -- db/queries/1nf.sql

-- Order 1031 had one cell saying "Clay mug, Spice jar set".
-- How many rows does order 1031 have in the flat sheet, and in the 1NF table?
select 'flat sheet' as source, count(*) as rows from staging.flat_sales where order_no = 1031
union all
select '1NF table', count(*) from staging.order_lines_1nf where order_no = 1031;

-- The 1NF rows for order 1031: one product per row, each with a price.
select product_name, unit_price, quantity
from staging.order_lines_1nf
where order_no = 1031
order by product_name;

-- Now a query that failed on the flat sheet works: every row with a Clay mug.
select count(*) as clay_mug_lines_flat from staging.flat_sales where product_name = 'Clay mug';
select count(*) as clay_mug_lines_1nf from staging.order_lines_1nf where product_name = 'Clay mug';
