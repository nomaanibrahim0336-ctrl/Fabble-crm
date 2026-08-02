\set ON_ERROR_STOP on
\pset pager off

-- ══════════════════════════════════════════════════════════════════════════
-- QA TEST SUITE — Live Inventory 3-pool tracking (Warehouse/Courier/Return)
-- Mirrors the spec's own test scenarios (section 7) as hard assertions
-- against apply_inventory_pool_action().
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

-- Runs `p_sql` expecting it to raise SQLSTATE 23514 (insufficient stock /
-- validation) containing `p_message_fragment`; fails the suite if it does
-- NOT raise, or raises something else.
create or replace function pg_temp.expect_error(p_label text, p_sql text, p_message_fragment text)
returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL: % => expected an error but none was raised', p_label;
exception
  when sqlstate '23514' then
    if position(p_message_fragment in sqlerrm) = 0 then
      raise exception 'FAIL: % => wrong error message: %', p_label, sqlerrm;
    end if;
    raise notice 'PASS: % raised expected error', p_label;
end $$;

-- ─── Master data: one product/variant, one default location ─────────────────
insert into public.locations (id, name, is_default)
values ('00000000-0000-0000-0000-00000000000f', 'Warehouse', true);

insert into public.products (id, title, status) values
  ('00000000-0000-0000-0000-0000000000a1', 'iPhone 15', 'active'),
  ('00000000-0000-0000-0000-0000000000a2', 'Samsung TV', 'active');

insert into public.variants (id, product_id, sku, price, cost) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 'IPH-15', 999.00, 700.00),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a2', 'SAM-TV', 1499.00, 1000.00);

insert into public.inventory_levels (variant_id, location_id, available)
values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f', 50),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000f', 100);

\echo ''
\echo '=== TEST 1: Normal handover flow (Warehouse 50 -> handover 20) ==='
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f',
  'handover', 20, 'manual', null, 'Order #T1', null, 'Test 1'
);
select pg_temp.expect('T1 warehouse',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 30);
select pg_temp.expect('T1 in_transit',
  (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 20);
select pg_temp.expect('T1 return',
  (select return_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 0);
select pg_temp.expect('T1 transaction logged',
  (select count(*) from public.inventory_pool_transactions where action = 'handover'), 1);

\echo ''
\echo '=== TEST 2: Delivery after handover (in-transit 20 -> deliver 15) ==='
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f',
  'delivery', 15, 'manual', null, 'Order #T1', null, 'Test 2'
);
select pg_temp.expect('T2 warehouse unchanged',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 30);
select pg_temp.expect('T2 in_transit',
  (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 5);
select pg_temp.expect('T2 return unchanged',
  (select return_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 0);

\echo ''
\echo '=== TEST 3: Return after delivery (in-transit 5 -> return 3) ==='
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f',
  'return_initiate', 3, 'manual', null, 'Return #T1', null, 'Test 3'
);
select pg_temp.expect('T3 warehouse unchanged',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 30);
select pg_temp.expect('T3 in_transit',
  (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 2);
select pg_temp.expect('T3 return',
  (select return_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 3);

\echo ''
\echo '=== TEST 4: Restock return (return 3 -> restock 3) ==='
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f',
  'return_restock', 3, 'manual', null, 'Return #T1', null, 'Test 4'
);
select pg_temp.expect('T4 warehouse',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 33);
select pg_temp.expect('T4 in_transit unchanged',
  (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 2);
select pg_temp.expect('T4 return',
  (select return_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 0);

\echo ''
\echo '=== TEST 5: Insufficient warehouse stock is rejected, nothing changes ==='
-- Warehouse currently 33; try to handover 60.
select pg_temp.expect_error(
  'T5 insufficient warehouse stock',
  $sql$select public.apply_inventory_pool_action(
    '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f',
    'handover', 60, 'manual', null, 'Order #T5', null, null
  )$sql$,
  'Insufficient warehouse stock'
);
select pg_temp.expect('T5 warehouse unchanged after failed handover',
  (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 33);
select pg_temp.expect('T5 in_transit unchanged after failed handover',
  (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000001'), 2);
select pg_temp.expect('T5 no extra transaction logged',
  (select count(*) from public.inventory_pool_transactions where reference_label = 'Order #T5'), 0);

\echo ''
\echo '=== TEST 5b: quantity must be positive, reference is mandatory ==='
select pg_temp.expect_error(
  'T5b zero quantity rejected',
  $sql$select public.apply_inventory_pool_action(
    '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f',
    'handover', 0, 'manual', null, 'Order #T5b', null, null
  )$sql$,
  'Quantity must be greater than 0'
);
select pg_temp.expect_error(
  'T5c missing reference rejected',
  $sql$select public.apply_inventory_pool_action(
    '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000f',
    'handover', 1, 'manual', null, '', null, null
  )$sql$,
  'A reference (order or return ID) is required'
);

\echo ''
\echo '=== TEST 6: Full cycle (Samsung TV, Warehouse 100) ==='
-- Step 1: Handover 40 -> W=60, C=40
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000f',
  'handover', 40, 'manual', null, 'Order #T6', null, 'Step 1'
);
select pg_temp.expect('T6.1 warehouse', (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 60);
select pg_temp.expect('T6.1 in_transit', (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 40);

-- Step 2: Deliver 25 -> W=60, C=15 (25 units gone forever)
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000f',
  'delivery', 25, 'manual', null, 'Order #T6', null, 'Step 2'
);
select pg_temp.expect('T6.2 warehouse', (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 60);
select pg_temp.expect('T6.2 in_transit', (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 15);

-- Step 3: Return 10 -> C=5, R=10
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000f',
  'return_initiate', 10, 'manual', null, 'Return #T6', null, 'Step 3'
);
select pg_temp.expect('T6.3 in_transit', (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 5);
select pg_temp.expect('T6.3 return', (select return_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 10);

-- Step 4: Restock 8 -> W=68, R=2
select public.apply_inventory_pool_action(
  '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000f',
  'return_restock', 8, 'manual', null, 'Return #T6', null, 'Step 4'
);
select pg_temp.expect('T6.4 warehouse', (select available from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 68);
select pg_temp.expect('T6.4 return', (select return_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 2);
select pg_temp.expect('T6.4 in_transit unchanged', (select in_transit_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'), 5);

-- Final verification: Active (W+C+R) + Delivered(25, tracked only via the
-- transaction log's sum of 'delivery' actions) = original 100.
select pg_temp.expect('T6 final active stock',
  (select available + in_transit_qty + return_qty from public.inventory_levels where variant_id='00000000-0000-0000-0000-000000000002'),
  75);
select pg_temp.expect('T6 delivered units (from transaction log)',
  (select coalesce(sum(quantity), 0) from public.inventory_pool_transactions
    where variant_id = '00000000-0000-0000-0000-000000000002' and action = 'delivery'),
  25);
select pg_temp.expect('T6 active + delivered = original 100', 75 + 25, 100);

\echo ''
\echo 'ALL TESTS PASSED'
