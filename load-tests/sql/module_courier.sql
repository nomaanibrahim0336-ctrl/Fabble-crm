-- Courier module: real book-courier claim pattern (this session's
-- optimistic lock) -> shipments insert -> order_timeline insert, as one
-- statement.
with candidate as (
  select id, status from orders where status = 'new' order by random() limit 1
),
claim as (
  update orders set status = 'packed'
  where id = (select id from candidate) and status = (select status from candidate)
  returning id
),
ship as (
  insert into shipments (order_id, courier, cn_number, cod_amount, status, status_raw)
  select id, 'leopards', 'LTB' || floor(random()*100000000)::text, 2500, 'booked', 'Booked' from claim
  returning order_id
)
insert into order_timeline (order_id, event, detail, actor)
select order_id, 'shipment_booked', '{"source":"loadtest"}'::jsonb, 'system:loadtest' from ship;
