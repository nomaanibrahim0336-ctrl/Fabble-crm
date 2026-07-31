-- Accounting v2 — correctness fixes to pass the master QA test suite.
--
-- Fixes applied:
--   1. Weighted Average Cost (WAC): variants.avg_cost + trigger on purchases.
--   2. COGS at cost-at-time-of-sale: order_items.unit_cost snapshot + trigger.
--   3. Correct order-status handling in the P&L functions:
--        - failed_attempt orders generate ZERO revenue and ZERO COGS.
--        - returned/refunded orders net out via refund_amount (supports
--          partial refunds) and are excluded from COGS (goods came back).
--        - the phantom 'deleted' status is dropped; soft-delete is deleted_at.
--   4. Function B (record purchase) + Function F (process return/restock).
--
-- Status vocabulary (from 20250101000500_orders.sql): there is NO 'failed' or
-- 'deleted' status. Failed delivery => 'failed_attempt'; soft delete =>
-- deleted_at. The v2 functions referenced 'deleted' (a no-op) and forgot
-- 'failed_attempt' entirely — the core bug this migration corrects.

-- ─── 1. Weighted Average Cost column + purchase trigger (Function A) ──────────
alter table public.variants
  add column if not exists avg_cost numeric(12,2);

-- Recompute weighted average cost after every purchase movement.
--   new_avg = (old_avg * old_qty + new_cost * new_qty) / (old_qty + new_qty)
-- old_qty is on-hand BEFORE this purchase, derived from the movement ledger
-- itself (running sum minus this row's delta) so it does not depend on the
-- order in which inventory_levels is updated.
create or replace function public.apply_weighted_average_cost()
returns trigger language plpgsql security definer as $$
declare
  v_old_qty  numeric;
  v_old_avg  numeric;
  v_new_qty  numeric := new.delta;
begin
  if new.reason <> 'purchase' or new.delta <= 0 or new.unit_cost is null then
    return new;
  end if;

  -- On-hand before this purchase = (all movements incl. this one) - this delta.
  select coalesce(sum(delta), 0) - new.delta
    into v_old_qty
    from public.inventory_movements
   where variant_id = new.variant_id;

  select coalesce(avg_cost, 0) into v_old_avg
    from public.variants where id = new.variant_id;

  if v_old_qty < 0 then v_old_qty := 0; end if;

  update public.variants
     set avg_cost = round(
           ((v_old_avg * v_old_qty) + (new.unit_cost * v_new_qty))
           / nullif(v_old_qty + v_new_qty, 0), 2)
   where id = new.variant_id;

  return new;
end;
$$;

drop trigger if exists trg_inventory_movements_wac on public.inventory_movements;
create trigger trg_inventory_movements_wac
  after insert on public.inventory_movements
  for each row execute function public.apply_weighted_average_cost();

-- ─── 2. COGS snapshot on order_items (Function C) ────────────────────────────
alter table public.order_items
  add column if not exists unit_cost numeric(12,2);

-- Stamp the variant's current weighted-average cost onto the line at sale time
-- so historical COGS never changes when later purchases move the average.
create or replace function public.stamp_order_item_cost()
returns trigger language plpgsql security definer as $$
begin
  if new.unit_cost is null and new.variant_id is not null then
    select coalesce(avg_cost, cost, 0) into new.unit_cost
      from public.variants where id = new.variant_id;
  end if;
  new.unit_cost := coalesce(new.unit_cost, 0);
  return new;
end;
$$;

drop trigger if exists trg_order_items_stamp_cost on public.order_items;
create trigger trg_order_items_stamp_cost
  before insert on public.order_items
  for each row execute function public.stamp_order_item_cost();

-- ─── 3. Function B: record an inventory purchase (drives WAC) ─────────────────
-- Inserts a purchase movement (fires the WAC trigger) and bumps on-hand stock.
create or replace function public.record_inventory_purchase(
  p_variant_id  uuid,
  p_location_id uuid,
  p_quantity    int,
  p_unit_cost   numeric,
  p_user_id     uuid default null
) returns void language plpgsql security definer as $$
begin
  if p_quantity <= 0 then
    raise exception 'purchase quantity must be positive';
  end if;

  insert into public.inventory_movements
    (variant_id, location_id, delta, reason, reference_type, unit_cost, user_id)
  values
    (p_variant_id, p_location_id, p_quantity, 'purchase', 'manual', p_unit_cost, p_user_id);

  insert into public.inventory_levels (variant_id, location_id, available)
  values (p_variant_id, p_location_id, p_quantity)
  on conflict (variant_id, location_id)
  do update set available = public.inventory_levels.available + excluded.available;
end;
$$;

-- ─── 4. Function F: process a return/refund + restock at original cost ────────
-- Deducts refund from revenue (via orders.refund_amount), flips status to
-- returned/refunded, and restocks every line at its ORIGINAL snapshot cost.
-- Restock movements use reason='return' so they do NOT re-trigger WAC.
create or replace function public.process_return(
  p_order_id      uuid,
  p_refund_amount numeric,
  p_location_id   uuid default null
) returns void language plpgsql security definer as $$
declare
  r record;
  v_loc uuid;
begin
  update public.orders
     set refund_amount  = coalesce(p_refund_amount, 0),
         status         = 'returned',
         payment_status = 'refunded'
   where id = p_order_id;

  for r in
    select oi.variant_id, oi.quantity, coalesce(oi.unit_cost, 0) as unit_cost
      from public.order_items oi
     where oi.order_id = p_order_id and oi.variant_id is not null
  loop
    v_loc := coalesce(
      p_location_id,
      (select location_id from public.inventory_levels
        where variant_id = r.variant_id order by available desc limit 1),
      (select id from public.locations order by is_default desc limit 1)
    );

    insert into public.inventory_movements
      (variant_id, location_id, delta, reason, reference_type, reference_id, unit_cost)
    values
      (r.variant_id, v_loc, r.quantity, 'return', 'order', p_order_id, r.unit_cost);

    if v_loc is not null then
      insert into public.inventory_levels (variant_id, location_id, available)
      values (r.variant_id, v_loc, r.quantity)
      on conflict (variant_id, location_id)
      do update set available = public.inventory_levels.available + excluded.available;
    end if;
  end loop;
end;
$$;

-- ─── 5. Corrected P&L functions ──────────────────────────────────────────────

-- Step 1: Net Revenue.
--   gross_sales      = Σ subtotal      (all counted orders, incl. returned)
--   total_discounts  = Σ discount
--   total_refunds    = Σ refund_amount
--   net_revenue      = Σ per-order net, where:
--       - returned / refunded orders contribute 0 (goods came back). This is
--         robust to the production return path, which flips status without
--         necessarily setting refund_amount — relying on refund_amount alone
--         would let a returned order count as full revenue.
--       - all other orders contribute subtotal − discount − refund_amount, so
--         a PARTIAL refund on a still-delivered order is netted correctly.
-- Excluded entirely: cancelled / failed_attempt / soft-deleted. Tax never added.
create or replace function public.pl_net_revenue(p_from date, p_to date)
returns table (
  gross_sales      numeric,
  total_discounts  numeric,
  total_refunds    numeric,
  net_revenue      numeric
) language sql stable security definer as $$
  select
    coalesce(sum(subtotal), 0),
    coalesce(sum(discount), 0),
    coalesce(sum(refund_amount), 0),
    coalesce(sum(
      case when status in ('returned', 'refunded') then 0
           else coalesce(subtotal,0) - coalesce(discount,0) - coalesce(refund_amount,0)
      end), 0)
  from public.orders
  where status not in ('cancelled', 'failed_attempt')
    and deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

-- Step 2: COGS = Σ(order_items.unit_cost × quantity) for orders whose goods
-- were actually consumed by the customer. Returned / refunded / failed_attempt
-- / cancelled orders are excluded (goods came back or never shipped).
create or replace function public.pl_cogs(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(oi.quantity * coalesce(oi.unit_cost, v.avg_cost, v.cost, 0)), 0)
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  left join public.variants v on v.id = oi.variant_id
  where o.status not in ('cancelled', 'failed_attempt', 'returned', 'refunded')
    and o.deleted_at is null
    and o.created_at::date >= p_from
    and o.created_at::date <= p_to;
$$;

-- Order count for AOV — successful orders only.
create or replace function public.pl_order_count(p_from date, p_to date)
returns bigint language sql stable security definer as $$
  select count(*)
  from public.orders
  where status not in ('cancelled', 'failed_attempt', 'returned', 'refunded')
    and deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

-- Failed delivery costs: filter by the order's created_at (not just existence)
-- and only include non-deleted orders, consistent with the other steps.
create or replace function public.pl_failed_delivery(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(fdc.total_failed_loss), 0)
  from public.failed_delivery_costs fdc
  join public.orders o on o.id = fdc.order_id
  where o.deleted_at is null
    and o.created_at::date >= p_from
    and o.created_at::date <= p_to;
$$;

-- ─── 6. Thread unit_cost through the existing atomic inventory-adjust path ────
-- So a stock-in recorded as reason='purchase' with a unit cost feeds the WAC
-- trigger via the same race-safe, RLS-checked function the inventory UI already
-- uses — no parallel purchase path. The old 6-arg signature is dropped in
-- favour of a 7-arg version whose p_unit_cost defaults to null (all existing
-- callers pass named args and keep working).
drop function if exists public.adjust_inventory_level(uuid, uuid, int, text, text, uuid);

create or replace function public.adjust_inventory_level(
  p_variant_id uuid,
  p_location_id uuid,
  p_delta int,
  p_reason text,
  p_reference_type text default 'manual',
  p_reference_id uuid default null,
  p_unit_cost numeric default null
)
returns public.inventory_levels
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level public.inventory_levels;
begin
  if not public.has_role(array['owner', 'manager']) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  insert into public.inventory_levels (variant_id, location_id, available, committed)
  values (p_variant_id, p_location_id, 0, 0)
  on conflict (variant_id, location_id) do nothing;

  update public.inventory_levels
  set available = available + p_delta
  where variant_id = p_variant_id and location_id = p_location_id
  returning * into v_level;

  insert into public.inventory_movements
    (variant_id, location_id, delta, reason, reference_type, reference_id, unit_cost, user_id)
  values
    (p_variant_id, p_location_id, p_delta, p_reason, p_reference_type, p_reference_id, p_unit_cost, auth.uid());

  return v_level;
end;
$$;

comment on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid, numeric) is
  'Atomically adjusts inventory_levels.available by delta and records the inventory_movements audit row (spec 6.4). For reason=purchase, p_unit_cost drives the weighted-average-cost trigger. owner/manager only.';

grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid, numeric) to authenticated;
