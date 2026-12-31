-- After migration 004 (3NF). Predict first, then run:
--   npm run db:query -- db/queries/3nf.sql

-- Bilal now has exactly one row, so exactly one city.
select customer_id, name, city from customers
where org_id = 'demo-company' and email = 'bilal.ahmed@example.pk';

-- Moving him is now ONE update to ONE row...
update customers set city = 'Islamabad'
where org_id = 'demo-company' and email = 'bilal.ahmed@example.pk';

-- ...and every one of his orders agrees, because they only point to him.
select o.order_id, o.ordered_at, c.name, c.city
from orders o
join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
where c.email = 'bilal.ahmed@example.pk' and o.org_id = 'demo-company'
order by o.ordered_at
limit 5;

-- The copy kept on purpose: what bottle buyers PAID vs the price TODAY.
select i.unit_price as paid, p.list_price as today, count(*) as lines
from order_items i
join products p on p.org_id = i.org_id and p.product_id = i.product_id
where p.name = 'Steel water bottle' and i.org_id = 'demo-company'
group by i.unit_price, p.list_price;
