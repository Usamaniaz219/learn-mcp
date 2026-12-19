-- INSERT ANOMALY. Stockroom starts selling a "Copper jug" (Kitchen, 3,000 PKR).
-- Nobody has bought it yet. Where does the sheet keep its price?
--
-- Predict first: how many rows mention the copper jug?
select count(*) as copper_jug_rows
from staging.flat_sales
where product_name = 'Copper jug';

-- Every row must be a sale, with an order, a date and a customer.
-- Try to add the product alone, with no sale. The table refuses it:
insert into staging.flat_sales (product_name, category, unit_price, quantity)
values ('Copper jug', 'Kitchen', 3000, 0);

-- The only way in is to invent a fake order and a fake customer:
insert into staging.flat_sales
  (order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
values (0, current_date, 'NOBODY', 'nobody@example.pk', 'Nowhere', 'Copper jug', 'Kitchen', 3000, 0);

-- ...and now a fake customer counts as a customer.
select count(distinct customer_email) as customers
from staging.flat_sales;
