-- DELETE ANOMALY. Mariam Iqbal has placed exactly one order (1111).
-- Her name, email and city exist ONLY on that order's rows.
--
-- Predict first: what does the sheet know about Mariam?
select distinct customer_name, customer_email, customer_city
from staging.flat_sales
where customer_email = 'mariam.iqbal@example.pk';

-- Mariam cancels order 1111, so its rows are deleted.
delete from staging.flat_sales
where order_no = 1111;

-- Predict: can Stockroom still email Mariam about a new offer?
select distinct customer_name, customer_email, customer_city
from staging.flat_sales
where customer_email = 'mariam.iqbal@example.pk';

-- No rows: deleting a SALE also deleted the CUSTOMER. Two different facts
-- lived in the same row, so removing one removed the other.
