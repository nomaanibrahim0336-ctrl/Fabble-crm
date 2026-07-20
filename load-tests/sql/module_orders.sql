-- Orders module: real POST /api/orders transaction shape, as one statement
-- (upsert_customer_by_phone RPC -> generate_order_number RPC -> orders
-- insert -> order_items insert -> order_timeline insert).
\set phone_n random(1, 999999)
with cust as (
  select upsert_customer_by_phone(jsonb_build_object('phone', '+9231' || lpad(:phone_n::text, 7, '0'), 'full_name', 'Bulk Customer', 'source', 'loadtest')) as id
),
ordnum as (
  select generate_order_number() as num
),
neworder as (
  insert into orders (order_number, customer_id, channel, status, payment_method, payment_status, subtotal, shipping_fee, discount, total)
  select ordnum.num, cust.id, 'manual', 'new', 'cod', 'pending', 2500, 0, 0, 2500
  from cust, ordnum
  returning id
),
item as (
  insert into order_items (order_id, title, sku, quantity, unit_price, total)
  select id, 'Load Test Item', 'LT-SKU', 1, 2500, 2500 from neworder
  returning order_id
)
insert into order_timeline (order_id, event, detail, actor)
select order_id, 'order_created', '{"source":"loadtest"}'::jsonb, 'system:loadtest' from item;
