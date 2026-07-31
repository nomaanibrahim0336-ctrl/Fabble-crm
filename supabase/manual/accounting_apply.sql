-- ════════════════════════════════════════════════════════════════════════════
-- MANUAL APPLY — Accounting v2 (schema + fixes), consolidated & idempotent.
--
-- Paste this whole file into the Supabase SQL Editor and Run. Safe to run more
-- than once: every statement uses "if not exists" / "create or replace" /
-- "drop ... if exists", so it applies whatever is missing and no-ops the rest.
--
-- Combines:
--   supabase/migrations/20260731010000_accounting_v2.sql       (tables/columns)
--   supabase/migrations/20260731020000_accounting_v2_fixes.sql (WAC/COGS/P&L)
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Per-order cost columns ──────────────────────────────────────────────────
alter table public.orders
  add column if not exists refund_amount        numeric(12,2) not null default 0,
  add column if not exists tax_collected        numeric(12,2) not null default 0,
  add column if not exists delivery_charge_paid numeric(12,2) not null default 0,
  add column if not exists pps_fee              numeric(12,2) not null default 0,
  add column if not exists sales_commission     numeric(12,2) not null default 0;

alter table public.inventory_movements
  add column if not exists unit_cost numeric(12,2);

-- ─── Failed delivery costs ───────────────────────────────────────────────────
create table if not exists public.failed_delivery_costs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  reverse_shipping_cost numeric(12,2) not null default 0,
  restocking_fee        numeric(12,2) not null default 0,
  total_failed_loss     numeric(12,2) generated always as (reverse_shipping_cost + restocking_fee) stored,
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id)
);

create index if not exists failed_delivery_costs_order_idx on public.failed_delivery_costs (order_id);

drop trigger if exists trg_failed_delivery_costs_updated_at on public.failed_delivery_costs;
create trigger trg_failed_delivery_costs_updated_at
  before update on public.failed_delivery_costs
  for each row execute function public.set_updated_at();

alter table public.failed_delivery_costs enable row level security;

drop policy if exists "failed_delivery_costs_select_active" on public.failed_delivery_costs;
create policy "failed_delivery_costs_select_active" on public.failed_delivery_costs
  for select to authenticated using (public.is_active_user());

drop policy if exists "failed_delivery_costs_write_managers" on public.failed_delivery_costs;
create policy "failed_delivery_costs_write_managers" on public.failed_delivery_costs
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- ─── Marketing spend ─────────────────────────────────────────────────────────
create table if not exists public.marketing_spend (
  id uuid primary key default gen_random_uuid(),
  spend_date date not null default current_date,
  channel text not null check (channel in ('meta', 'google', 'tiktok', 'other')),
  amount numeric(12,2) not null check (amount > 0),
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists marketing_spend_date_idx on public.marketing_spend (spend_date desc);
create index if not exists marketing_spend_channel_date_idx on public.marketing_spend (channel, spend_date desc);

drop trigger if exists trg_marketing_spend_updated_at on public.marketing_spend;
create trigger trg_marketing_spend_updated_at
  before update on public.marketing_spend
  for each row execute function public.set_updated_at();

alter table public.marketing_spend enable row level security;

drop policy if exists "marketing_spend_select_active" on public.marketing_spend;
create policy "marketing_spend_select_active" on public.marketing_spend
  for select to authenticated using (public.is_active_user());

drop policy if exists "marketing_spend_write_managers" on public.marketing_spend;
create policy "marketing_spend_write_managers" on public.marketing_spend
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- ─── Expenses categories: add 'software' and 'tax' ───────────────────────────
alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses
  add constraint expenses_category_check check (category in (
    'operational', 'courier', 'ads', 'packaging', 'salaries',
    'rent', 'utilities', 'software', 'tax', 'other'
  ));

-- ─── Weighted Average Cost: column + purchase trigger ────────────────────────
alter table public.variants
  add column if not exists avg_cost numeric(12,2);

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

-- ─── COGS snapshot on order_items ────────────────────────────────────────────
alter table public.order_items
  add column if not exists unit_cost numeric(12,2);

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

-- ─── Function B: record an inventory purchase (drives WAC) ────────────────────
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

-- ─── Function F: process a return/refund + restock at original cost ───────────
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

-- ─── Corrected P&L functions ─────────────────────────────────────────────────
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

create or replace function public.pl_order_count(p_from date, p_to date)
returns bigint language sql stable security definer as $$
  select count(*)
  from public.orders
  where status not in ('cancelled', 'failed_attempt', 'returned', 'refunded')
    and deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

create or replace function public.pl_failed_delivery(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(fdc.total_failed_loss), 0)
  from public.failed_delivery_costs fdc
  join public.orders o on o.id = fdc.order_id
  where o.deleted_at is null
    and o.created_at::date >= p_from
    and o.created_at::date <= p_to;
$$;

-- The remaining P&L functions (unchanged from 20260731010000 but included so a
-- fresh apply is complete): marketing, logistics, pps, commissions, overheads,
-- tax expense.
create or replace function public.pl_marketing(p_from date, p_to date)
returns table (channel text, total numeric) language sql stable security definer as $$
  select channel, coalesce(sum(amount), 0) as total
  from public.marketing_spend
  where spend_date >= p_from and spend_date <= p_to
  group by channel
  order by total desc;
$$;

create or replace function public.pl_outbound_logistics(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(delivery_charge_paid), 0)
  from public.orders
  where deleted_at is null
    and created_at::date >= p_from and created_at::date <= p_to;
$$;

create or replace function public.pl_pps_fees(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(pps_fee), 0)
  from public.orders
  where deleted_at is null
    and created_at::date >= p_from and created_at::date <= p_to;
$$;

create or replace function public.pl_commissions(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(sales_commission), 0)
  from public.orders
  where deleted_at is null
    and created_at::date >= p_from and created_at::date <= p_to;
$$;

create or replace function public.pl_fixed_overheads(p_from date, p_to date)
returns table (category text, total numeric) language sql stable security definer as $$
  select category, coalesce(sum(amount), 0) as total
  from public.expenses
  where category <> 'tax'
    and expense_date >= p_from and expense_date <= p_to
  group by category
  order by total desc;
$$;

create or replace function public.pl_tax_expense(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(amount), 0)
  from public.expenses
  where category = 'tax'
    and expense_date >= p_from and expense_date <= p_to;
$$;

-- ─── Thread unit_cost through the atomic inventory-adjust path ────────────────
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

grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid, numeric) to authenticated;

-- ─── Drop superseded v1 accounting functions if present ──────────────────────
drop function if exists public.accounting_revenue(date, date);
drop function if exists public.accounting_cogs(date, date);
drop function if exists public.accounting_order_count(date, date);
