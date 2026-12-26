-- UPDATE ANOMALY. Bilal Ahmed moved from Karachi to Lahore in July.
-- His city is copied onto every one of his rows, so a move means many edits.
--
-- Predict first: how many different cities does the sheet give Bilal?
select customer_city, count(*) as rows, min(order_date) as first_seen, max(order_date) as last_seen
from staging.flat_sales
where customer_email = 'bilal.ahmed@example.pk'
group by customer_city
order by first_seen;

-- Someone "fixes" it, but only on the rows from October onwards.
update staging.flat_sales
set customer_city = 'Lahore'
where customer_email = 'bilal.ahmed@example.pk'
  and order_date >= '2026-10-01';

-- Predict: is the sheet consistent now? Ask again.
select customer_city, count(*) as rows
from staging.flat_sales
where customer_email = 'bilal.ahmed@example.pk'
group by customer_city;

-- Still two cities. One fact (where Bilal lives) is stored many times, and
-- one missed row is enough to make it disagree with itself.
-- A report of "sales by city" now splits Bilal across two cities.
select customer_city, sum(unit_price * quantity) as revenue_pkr
from staging.flat_sales
where customer_email = 'bilal.ahmed@example.pk'
group by customer_city;
