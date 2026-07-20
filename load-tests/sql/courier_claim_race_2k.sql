-- Courier-booking claim race: simulates many concurrent "Book courier"
-- clicks (single-order route + the bulk-of-1 fallback both use this exact
-- pattern) racing on the SAME 50 packed orders. This is the optimistic-lock
-- fix added this session (UPDATE ... WHERE status = 'packed' RETURNING *,
-- claimed BEFORE the (real, non-cancellable) courier API call) — correct
-- behaviour: exactly one winner per order, logged once each, regardless of
-- how many concurrent clients raced for it.
\set hot random(1, 50)
with target as (
  select order_id from hot_orders_lookup where n = :hot
),
claim as (
  update orders set status = 'booked'
  where id = (select order_id from target) and status = 'packed'
  returning id
)
insert into race_claims (order_id) select id from claim;
