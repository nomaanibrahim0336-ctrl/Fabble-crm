-- Courier-sync module: this session's new pattern (extending "Sync now" to
-- PostEx) -- read a non-terminal PostEx shipment, update status + timeline,
-- as one statement.
with candidate as (
  select s.id as shipment_id, s.order_id, s.status
  from shipments s
  where s.courier = 'postex' and s.status not in ('delivered','returned','lost','cancelled')
  order by random() limit 1
),
upd as (
  update shipments set status = 'in_transit', status_raw = 'Load test sync', last_polled_at = now()
  where id = (select shipment_id from candidate) and status = (select status from candidate)
  returning order_id
)
insert into order_timeline (order_id, event, detail, actor)
select order_id, 'shipment_status_changed', '{"source":"loadtest_sync"}'::jsonb, 'system:loadtest' from upd;
