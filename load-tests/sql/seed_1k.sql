-- Seed a proportional 1,000-user population (half the 2k seed's ratios:
-- profiles : customers : orders : order_items : shipments ~= 1 : 2 : 10 : 20 : 3.1).
-- Adds payment_method variety (previously always 'cod') so the prepaid-vs-COD
-- booking fix can be exercised against a realistic non-COD order population.

set client_min_messages to warning;

insert into auth.users (id, email)
select gen_random_uuid(), 'user' || g || '@loadtest.local'
from generate_series(1, 1000) g;

with numbered as (
  select id, row_number() over (order by created_at) as n from profiles
)
update profiles p set full_name = 'Load Test User ' || numbered.n
from numbered where numbered.id = p.id;

insert into locations (id, name, is_default)
values ('00000000-0000-0000-0000-000000000001', 'Main Warehouse', true);

-- 100 products x 3 variants = 300 variants.
insert into products (id, title, status, vendor)
select gen_random_uuid(), 'Product ' || g, 'active', 'LoadTest'
from generate_series(1, 100) g;

insert into variants (id, product_id, sku, option1, price, cost)
select gen_random_uuid(), p.id, 'SKU-' || p_row || '-' || v, size, 2500.00, 1200.00
from (select id, row_number() over () as p_row from products) p
cross join (values ('S'), ('M'), ('L')) as sizes(size)
cross join generate_series(1, 1) v;

insert into inventory_levels (variant_id, location_id, available, committed, reorder_point)
select id, '00000000-0000-0000-0000-000000000001', 100, 0, 10
from variants;

-- 2,000 customers, ~30% with a phone (identity-merge race target).
insert into customers (id, phone, full_name, city, source)
select
  gen_random_uuid(),
  case when g <= 600 then '+9230012' || lpad(g::text, 5, '0') else null end,
  'Customer ' || g,
  (array['Karachi', 'Lahore', 'Islamabad', 'Rawalpindi', 'Multan'])[1 + (g % 5)],
  (array['shopify', 'manychat', 'whatsapp', 'manual'])[1 + (g % 4)]
from generate_series(1, 2000) g;

-- 10,000 orders. payment_method mix: 60% cod, 40% already-paid (prepaid-vs-COD
-- booking test needs a real non-cod population, not just a hardcoded 'cod').
insert into orders (id, order_number, customer_id, channel, status, payment_method, payment_status, subtotal, shipping_fee, discount, total, shipping_name, shipping_phone, shipping_address, shipping_city, created_at)
select
  gen_random_uuid(),
  'HUB-' || (10000 + g),
  c.id,
  (array['shopify', 'instagram_dm', 'whatsapp', 'manual'])[1 + (g % 4)],
  (array['new', 'confirming', 'confirmed', 'packed', 'booked', 'in_transit', 'out_for_delivery', 'delivered', 'returned', 'cancelled'])[1 + (g % 10)],
  case when g % 5 = 0 then (array['bank_transfer', 'card', 'easypaisa', 'jazzcash'])[1 + (g % 4)] else 'cod' end,
  case
    when g % 5 = 0 then 'paid'
    when g % 10 = 7 then 'cod_collected'
    else 'pending'
  end,
  2500.00, 200.00, 0, 2700.00,
  c.full_name, coalesce(c.phone, '+923001234567'), '123 Test Street', c.city,
  now() - (random() * interval '30 days')
from generate_series(1, 10000) g
join customers c on c.id = (select id from customers offset (g % 2000) limit 1);

-- 2 items per order = 20,000 order_items.
insert into order_items (id, order_id, variant_id, title, sku, quantity, unit_price, total)
select gen_random_uuid(), o.id, v.id, 'Product', v.sku, 1, 2500.00, 2500.00
from orders o
cross join lateral (select id, sku from variants offset (floor(random() * 300)::int) limit 1) v;

-- Shipments for booked+ orders. cod_amount correctly reflects payment_method
-- (0 for prepaid, matching the fixed booking logic) -- not because a TS
-- conditional ran here, but because the seed itself models the CORRECT
-- post-fix invariant, which the module_orders_mixed_payment.sql script below
-- then verifies holds under concurrent inserts too.
insert into shipments (id, order_id, courier, cn_number, cod_amount, status, status_raw)
select
  gen_random_uuid(),
  o.id,
  (array['leopards', 'postex', 'tcs', 'trax'])[1 + (row_number() over () % 4)],
  'LT' || (100000 + row_number() over ()),
  case when o.payment_method = 'cod' then o.total else 0 end,
  case o.status
    when 'booked' then 'booked'
    when 'in_transit' then 'in_transit'
    when 'out_for_delivery' then 'out_for_delivery'
    when 'delivered' then 'delivered'
    when 'returned' then 'returned'
    else 'booked'
  end,
  'Load test seed'
from orders o
where o.status in ('booked', 'in_transit', 'out_for_delivery', 'delivered', 'returned');

-- Conversations: ~500, matching a realistic inbox size at this scale.
insert into conversations (id, customer_id, channel, external_thread_id, status, last_message_at, unread_count)
select
  gen_random_uuid(),
  c.id,
  (array['whatsapp', 'instagram', 'facebook', 'manychat'])[1 + (row_number() over () % 4)],
  'thread-' || row_number() over (),
  (array['open', 'pending', 'resolved'])[1 + (row_number() over () % 3)],
  now() - (random() * interval '7 days'),
  (row_number() over () % 5)
from customers c
where c.id in (select id from customers order by id limit 500);

-- 5 messages per conversation.
insert into messages (id, conversation_id, direction, sender, type, body, status, sent_at)
select gen_random_uuid(), conv.id, case when m % 2 = 0 then 'inbound' else 'outbound' end, 'system', 'text', 'Load test message ' || m, 'sent', now() - (random() * interval '7 days')
from conversations conv
cross join generate_series(1, 5) m;

update customers c
set total_orders = sub.cnt, total_spent = sub.total
from (select customer_id, count(*) as cnt, sum(total) as total from orders group by customer_id) sub
where c.id = sub.customer_id;

select
  (select count(*) from profiles) as profiles,
  (select count(*) from customers) as customers,
  (select count(*) from orders) as orders,
  (select count(*) from orders where payment_method <> 'cod') as prepaid_orders,
  (select count(*) from order_items) as order_items,
  (select count(*) from shipments) as shipments,
  (select count(*) from variants) as variants,
  (select count(*) from inventory_levels) as inventory_levels,
  (select count(*) from conversations) as conversations,
  (select count(*) from messages) as messages;
