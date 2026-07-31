\set ON_ERROR_STOP on
\pset pager off

-- ══════════════════════════════════════════════════════════════════════════
-- MASTER QA TEST SUITE — E-Commerce Accounting & P&L
-- Permanent master data + 7 dynamic test cases, each a hard assertion.
-- Test month = 2026-02 (February). Boundary orders on Jan 31 / Feb 1.
-- ══════════════════════════════════════════════════════════════════════════

create or replace function pg_temp.expect(p_label text, p_got numeric, p_want numeric)
returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then
    raise exception 'FAIL: % => got %, want %', p_label, p_got, p_want;
  else
    raise notice 'PASS: % = %', p_label, p_got;
  end if;
end $$;

-- UUID map:
--   location            0000...0f
--   variants v1/v2/v3   0000...01 / 02 / 03  (P001 / P002 / P003)
--   products p1/p2/p3   0000...a1 / a2 / a3
--   orders  o2/o3/o4    0000...d2 / d3 / d4
--   boundary jan31/feb01 0000...e1 / e2

-- ─── SECTION 3: PERMANENT TEST DATA ──────────────────────────────────────────
insert into public.locations (id, name, is_default)
values ('00000000-0000-0000-0000-00000000000f', 'Warehouse', true);

insert into public.products (id, title, status) values
  ('00000000-0000-0000-0000-0000000000a1', 'Cotton T-Shirt', 'active'),
  ('00000000-0000-0000-0000-0000000000a2', 'Denim Jeans',    'active'),
  ('00000000-0000-0000-0000-0000000000a3', 'Silk Scarf',     'active');

insert into public.variants (id, product_id, sku, price, cost) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 'P001', 50.00, 15.00),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a2', 'P002', 80.00, 30.00),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000a3', 'P003', 40.00, 12.00);

-- Opening stock (Day 1) as purchases -> WAC trigger sets each opening avg_cost.
select public.record_inventory_purchase('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000f',100,15.00);
select public.record_inventory_purchase('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-00000000000f',50, 30.00);
select public.record_inventory_purchase('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-00000000000f',200,12.00);

insert into public.expenses (category, amount, description, expense_date) values
  ('salaries',  5000, 'Feb salaries',  '2026-02-01'),
  ('rent',      1200, 'Feb rent',      '2026-02-01'),
  ('utilities',  300, 'Feb utilities', '2026-02-01'),
  ('software',   100, 'Feb software',  '2026-02-01');

\echo ''
\echo 'TEST 1: Weighted Average Cost update on purchase'
select public.record_inventory_purchase('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000f',50,18.00);
select pg_temp.expect('T1 avg_cost P001',
  (select avg_cost from public.variants where id='00000000-0000-0000-0000-000000000001'), 16.00);
select pg_temp.expect('T1 on-hand P001',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 150);

\echo ''
\echo 'TEST 2: Standard delivered order (COGS @ WAC, tax excluded)'
insert into public.orders (id, status, subtotal, discount, tax_collected, delivery_charge_paid, pps_fee, sales_commission, created_at)
values ('00000000-0000-0000-0000-0000000000d2','delivered',500,50,40,25,10,15,'2026-02-10');
insert into public.shipments (order_id, status, delivered_at, courier, cod_amount)
values ('00000000-0000-0000-0000-0000000000d2', 'delivered', '2026-02-10 14:00:00+00', 'leopards', 450);
insert into public.order_items (order_id, variant_id, quantity, unit_price)
values ('00000000-0000-0000-0000-0000000000d2','00000000-0000-0000-0000-000000000001',10,50);
select pg_temp.expect('T2 stamped unit_cost',
  (select unit_cost from public.order_items where order_id='00000000-0000-0000-0000-0000000000d2'), 16.00);

\echo ''
\echo 'TEST 3: Failed delivery — zero revenue, separate cost buckets'
insert into public.orders (id, status, subtotal, discount, delivery_charge_paid, pps_fee, sales_commission, created_at)
values ('00000000-0000-0000-0000-0000000000d3','failed_attempt',80,0,15,5,5,'2026-02-12');
insert into public.order_items (order_id, variant_id, quantity, unit_price)
values ('00000000-0000-0000-0000-0000000000d3','00000000-0000-0000-0000-000000000002',1,80);
insert into public.failed_delivery_costs (order_id, reverse_shipping_cost, restocking_fee)
values ('00000000-0000-0000-0000-0000000000d3',8,4);

\echo ''
\echo 'TEST 4: Return & refund — restock, revenue nets to 0, no COGS'
insert into public.orders (id, status, subtotal, discount, created_at)
values ('00000000-0000-0000-0000-0000000000d4','delivered',200,20,'2026-02-15');
insert into public.shipments (order_id, status, delivered_at, courier, cod_amount)
values ('00000000-0000-0000-0000-0000000000d4', 'delivered', '2026-02-15 10:00:00+00', 'leopards', 180);
insert into public.order_items (order_id, variant_id, quantity, unit_price)
values ('00000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000003',5,40);
select pg_temp.expect('T4 P003 stock pre-return',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000003'), 200);
select public.process_return('00000000-0000-0000-0000-0000000000d4',180);
select pg_temp.expect('T4 P003 stock post-return',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000003'), 205);
select pg_temp.expect('T4 order refund_amount',
  (select refund_amount from public.orders where id='00000000-0000-0000-0000-0000000000d4'), 180);
select pg_temp.expect('T4 P003 avg_cost unchanged',
  (select avg_cost from public.variants where id='00000000-0000-0000-0000-000000000003'), 12.00);

\echo ''
\echo 'TEST 5: Marketing + overheads aggregation'
insert into public.marketing_spend (spend_date, channel, amount) values
  ('2026-02-02','meta',200),
  ('2026-02-08','google',150),
  ('2026-02-20','tiktok',100);

\echo ''
\echo 'TEST 6: Month-boundary orders (leakage guard)'
insert into public.orders (id, status, subtotal, discount, created_at)
values ('00000000-0000-0000-0000-0000000000e1','delivered',999,0,'2026-01-31');
insert into public.shipments (order_id, status, delivered_at, courier, cod_amount)
values ('00000000-0000-0000-0000-0000000000e1', 'delivered', '2026-01-31 18:00:00+00', 'leopards', 999);
insert into public.orders (id, status, subtotal, discount, created_at)
values ('00000000-0000-0000-0000-0000000000e2','delivered',111,0,'2026-02-01');
insert into public.shipments (order_id, status, delivered_at, courier, cod_amount)
values ('00000000-0000-0000-0000-0000000000e2', 'delivered', '2026-02-01 09:00:00+00', 'leopards', 111);

\echo ''
\echo '=== FEBRUARY P&L aggregate assertions (2026-02-01 .. 2026-02-28) ==='
select pg_temp.expect('Feb gross_sales',    (select gross_sales    from public.pl_net_revenue('2026-02-01','2026-02-28')), 811);
select pg_temp.expect('Feb total_discounts',(select total_discounts from public.pl_net_revenue('2026-02-01','2026-02-28')), 70);
select pg_temp.expect('Feb total_refunds',  (select total_refunds  from public.pl_net_revenue('2026-02-01','2026-02-28')), 180);
select pg_temp.expect('Feb net_revenue',    (select net_revenue    from public.pl_net_revenue('2026-02-01','2026-02-28')), 561);

select pg_temp.expect('Feb COGS', public.pl_cogs('2026-02-01','2026-02-28'), 160);
select pg_temp.expect('Feb gross_profit',
  (select net_revenue from public.pl_net_revenue('2026-02-01','2026-02-28')) - public.pl_cogs('2026-02-01','2026-02-28'), 401);

select pg_temp.expect('Feb marketing total',
  (select coalesce(sum(total),0) from public.pl_marketing('2026-02-01','2026-02-28')), 450);
select pg_temp.expect('Feb outbound logistics', public.pl_outbound_logistics('2026-02-01','2026-02-28'), 25);
select pg_temp.expect('Feb PPS fees', public.pl_pps_fees('2026-02-01','2026-02-28'), 10);
select pg_temp.expect('Feb failed delivery', public.pl_failed_delivery('2026-02-01','2026-02-28'), 12);
select pg_temp.expect('T3 forward+reverse separation (o003)',
  (select delivery_charge_paid from public.orders where id='00000000-0000-0000-0000-0000000000d3')
  + (select total_failed_loss from public.failed_delivery_costs where order_id='00000000-0000-0000-0000-0000000000d3'), 27);
select pg_temp.expect('Feb commissions', public.pl_commissions('2026-02-01','2026-02-28'), 15);
select pg_temp.expect('Feb fixed overheads',
  (select coalesce(sum(total),0) from public.pl_fixed_overheads('2026-02-01','2026-02-28')), 6600);
select pg_temp.expect('Feb order count', public.pl_order_count('2026-02-01','2026-02-28'), 2);

\echo ''
\echo '=== TEST 7: Empty month (March) — zeros, no div-by-zero ==='
select pg_temp.expect('Mar net_revenue', (select net_revenue from public.pl_net_revenue('2026-03-01','2026-03-31')), 0);
select pg_temp.expect('Mar COGS', public.pl_cogs('2026-03-01','2026-03-31'), 0);
select pg_temp.expect('Mar order count', public.pl_order_count('2026-03-01','2026-03-31'), 0);

\echo ''
\echo '=== TEST 8: Returned order with NO refund_amount (production return path) ==='
-- The app flips status to returned without necessarily setting refund_amount.
-- Net revenue for such an order MUST still be 0 (goods came back), and gross
-- sales still records the subtotal. Isolated in April so Feb totals stand.
insert into public.orders (id, status, subtotal, discount, created_at)
values ('00000000-0000-0000-0000-0000000000a4','returned',300,0,'2026-04-05');
insert into public.shipments (order_id, status, delivered_at, courier, cod_amount)
values ('00000000-0000-0000-0000-0000000000a4', 'delivered', '2026-04-05 12:00:00+00', 'leopards', 300);
insert into public.order_items (order_id, variant_id, quantity, unit_price)
values ('00000000-0000-0000-0000-0000000000a4','00000000-0000-0000-0000-000000000002',3,80);
select pg_temp.expect('Apr net_revenue (returned, refund unset)',
  (select net_revenue from public.pl_net_revenue('2026-04-01','2026-04-30')), 0);
select pg_temp.expect('Apr gross_sales (subtotal still recorded)',
  (select gross_sales from public.pl_net_revenue('2026-04-01','2026-04-30')), 300);
select pg_temp.expect('Apr COGS (returned excluded)',
  public.pl_cogs('2026-04-01','2026-04-30'), 0);

\echo ''
\echo '=== TEST 9: WAC via production adjust_inventory_level(purchase) path ==='
-- Same trigger, driven through the atomic inventory-adjust RPC the UI uses.
insert into public.variants (id, product_id, sku, price, cost)
values ('00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-0000000000a1','P009',60,20);
-- Opening 10 @ 20, then 10 @ 30 -> avg 25.00, on-hand 20.
select public.adjust_inventory_level('00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-00000000000f',10,'purchase','manual',null,20.00);
select public.adjust_inventory_level('00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-00000000000f',10,'purchase','manual',null,30.00);
select pg_temp.expect('T9 avg_cost via adjust path',
  (select avg_cost from public.variants where id='00000000-0000-0000-0000-000000000009'), 25.00);
select pg_temp.expect('T9 on-hand via adjust path',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000009'), 20);
-- A non-purchase movement with a unit cost must NOT move the average.
select public.adjust_inventory_level('00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-00000000000f',5,'correction');
select pg_temp.expect('T9 avg_cost unchanged by correction',
  (select avg_cost from public.variants where id='00000000-0000-0000-0000-000000000009'), 25.00);

\echo ''
\echo '=== TEST 10: Partial refund on a delivered order (goods kept) ==='
-- Delivered order stays delivered; refund reduces revenue but NOT COGS/stock.
-- May, isolated. subtotal 1000, discount 0, refund 300 -> net revenue 700,
-- and COGS still applies (10 units of P002 @ its stamped cost 30.00 = 300).
insert into public.orders (id, status, subtotal, discount, refund_amount, created_at)
values ('00000000-0000-0000-0000-0000000000b5','delivered',1000,0,300,'2026-05-10');
insert into public.shipments (order_id, status, delivered_at, courier, cod_amount)
values ('00000000-0000-0000-0000-0000000000b5', 'delivered', '2026-05-10 16:00:00+00', 'leopards', 700);
insert into public.order_items (order_id, variant_id, quantity, unit_price)
values ('00000000-0000-0000-0000-0000000000b5','00000000-0000-0000-0000-000000000002',10,100);
select pg_temp.expect('May net_revenue (1000 - 0 - 300)',
  (select net_revenue from public.pl_net_revenue('2026-05-01','2026-05-31')), 700);
select pg_temp.expect('May total_refunds',
  (select total_refunds from public.pl_net_revenue('2026-05-01','2026-05-31')), 300);
select pg_temp.expect('May COGS still charged (goods kept)',
  public.pl_cogs('2026-05-01','2026-05-31'), 300);
select pg_temp.expect('May order counts as a sale',
  public.pl_order_count('2026-05-01','2026-05-31'), 1);

\echo ''
\echo '████████████████████████████████████████████████'
\echo '  ALL ASSERTIONS PASSED — suite is green'
\echo '████████████████████████████████████████████████'
