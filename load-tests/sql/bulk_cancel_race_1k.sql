-- Bulk-cancel race: mirrors the FIXED /api/shipments/bulk/cancel SQL --
-- an optimistic lock (.eq("status", shipment.status)) now guards the update,
-- so only the request that actually flips the row writes an order_timeline
-- event. The pre-fix version of this same script (no lock) produced
-- 1,000+ duplicate "shipment_cancelled" timeline entries per shipment under
-- this exact test at 90-way concurrency -- this re-run verifies the fix.
\set hot random(1, 30)
with target as (
  select shipment_id, order_id from hot_cancellable_lookup where n = :hot
),
upd as (
  update shipments set status = 'cancelled'
  where id = (select shipment_id from target) and status <> 'cancelled'
  returning id, order_id
)
insert into order_timeline (order_id, event, detail, actor)
select order_id, 'shipment_cancelled', '{"source":"bulk_race_test_v2"}'::jsonb, 'system:loadtest'
from upd;
