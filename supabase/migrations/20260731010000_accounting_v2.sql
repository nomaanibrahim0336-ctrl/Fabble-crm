-- Accounting v2: full spec-compliant P&L data model.
-- Adds per-order cost columns, failed delivery table, marketing spend table,
-- unit_cost on inventory movements, and replaces the v1 P&L SQL functions.

-- ─── 1. Per-order cost columns ───────────────────────────────────────────────
alter table public.orders
  add column if not exists refund_amount      numeric(12,2) not null default 0,
  add column if not exists tax_collected      numeric(12,2) not null default 0,
  add column if not exists delivery_charge_paid numeric(12,2) not null default 0,
  add column if not exists pps_fee            numeric(12,2) not null default 0,
  add column if not exists sales_commission   numeric(12,2) not null default 0;

-- ─── 2. Unit cost on inventory movements (for weighted average tracking) ─────
alter table public.inventory_movements
  add column if not exists unit_cost numeric(12,2);

-- ─── 3. Failed delivery costs ────────────────────────────────────────────────
create table public.failed_delivery_costs (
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

create index failed_delivery_costs_order_idx on public.failed_delivery_costs (order_id);

create trigger trg_failed_delivery_costs_updated_at
  before update on public.failed_delivery_costs
  for each row execute function public.set_updated_at();

alter table public.failed_delivery_costs enable row level security;

create policy "failed_delivery_costs_select_active" on public.failed_delivery_costs
  for select to authenticated using (public.is_active_user());

create policy "failed_delivery_costs_write_managers" on public.failed_delivery_costs
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- ─── 4. Marketing spend (channel-level daily tracking) ───────────────────────
create table public.marketing_spend (
  id uuid primary key default gen_random_uuid(),
  spend_date date not null default current_date,
  channel text not null check (channel in ('meta', 'google', 'tiktok', 'other')),
  amount numeric(12,2) not null check (amount > 0),
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index marketing_spend_date_idx on public.marketing_spend (spend_date desc);
create index marketing_spend_channel_date_idx on public.marketing_spend (channel, spend_date desc);

create trigger trg_marketing_spend_updated_at
  before update on public.marketing_spend
  for each row execute function public.set_updated_at();

alter table public.marketing_spend enable row level security;

create policy "marketing_spend_select_active" on public.marketing_spend
  for select to authenticated using (public.is_active_user());

create policy "marketing_spend_write_managers" on public.marketing_spend
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- ─── 5. Add 'software' to expenses categories ────────────────────────────────
alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses
  add constraint expenses_category_check check (category in (
    'operational', 'courier', 'ads', 'packaging', 'salaries',
    'rent', 'utilities', 'software', 'other'
  ));

-- ─── 6. Tax expense tracking (income tax / irrecoverable VAT) ────────────────
-- Stored in the expenses table under a new dedicated type so it appears
-- as its own line in the P&L below Operating Profit.
-- The category 'tax' is separate from the 8 operating expense categories.
alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses
  add constraint expenses_category_check check (category in (
    'operational', 'courier', 'ads', 'packaging', 'salaries',
    'rent', 'utilities', 'software', 'tax', 'other'
  ));

-- ─── 7. Full spec-compliant P&L SQL functions ────────────────────────────────

-- Step 1: Net Revenue = Gross Sales − Discounts − Refunds (tax excluded)
-- Excludes returned orders from gross sales; refund_amount deducted separately.
create or replace function public.pl_net_revenue(p_from date, p_to date)
returns table (
  gross_sales      numeric,
  total_discounts  numeric,
  total_refunds    numeric,
  net_revenue      numeric
) language sql stable security definer as $$
  select
    coalesce(sum(subtotal), 0)                         as gross_sales,
    coalesce(sum(discount), 0)                         as total_discounts,
    coalesce(sum(refund_amount), 0)                    as total_refunds,
    coalesce(sum(subtotal - discount - refund_amount), 0) as net_revenue
  from public.orders
  where status not in ('returned', 'cancelled', 'deleted')
    and deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

-- Step 2: COGS = sum(order_items.quantity × variants.cost) for non-returned orders
create or replace function public.pl_cogs(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(oi.quantity * coalesce(v.cost, 0)), 0)
  from public.order_items oi
  join public.variants v on v.id = oi.variant_id
  join public.orders o on o.id = oi.order_id
  where o.status not in ('returned', 'cancelled', 'deleted')
    and o.deleted_at is null
    and o.created_at::date >= p_from
    and o.created_at::date <= p_to;
$$;

-- Step 4a: Marketing spend total and by channel
create or replace function public.pl_marketing(p_from date, p_to date)
returns table (channel text, total numeric) language sql stable security definer as $$
  select channel, coalesce(sum(amount), 0) as total
  from public.marketing_spend
  where spend_date >= p_from and spend_date <= p_to
  group by channel
  order by total desc;
$$;

-- Step 4b: Outbound logistics (delivery charges paid by the business)
create or replace function public.pl_outbound_logistics(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(delivery_charge_paid), 0)
  from public.orders
  where deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

-- Step 4c: Warehousing / PPS fees
create or replace function public.pl_pps_fees(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(pps_fee), 0)
  from public.orders
  where deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

-- Step 4d: Failed delivery costs (reverse + restocking fees only)
create or replace function public.pl_failed_delivery(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(fdc.total_failed_loss), 0)
  from public.failed_delivery_costs fdc
  join public.orders o on o.id = fdc.order_id
  where o.created_at::date >= p_from
    and o.created_at::date <= p_to;
$$;

-- Step 4e: Sales commissions
create or replace function public.pl_commissions(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(sales_commission), 0)
  from public.orders
  where deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

-- Step 4f: Fixed overheads (all expense categories except 'tax')
create or replace function public.pl_fixed_overheads(p_from date, p_to date)
returns table (category text, total numeric) language sql stable security definer as $$
  select category, coalesce(sum(amount), 0) as total
  from public.expenses
  where category <> 'tax'
    and expense_date >= p_from
    and expense_date <= p_to
  group by category
  order by total desc;
$$;

-- Step 6: Tax expense (income tax / irrecoverable VAT from expenses table)
create or replace function public.pl_tax_expense(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(amount), 0)
  from public.expenses
  where category = 'tax'
    and expense_date >= p_from
    and expense_date <= p_to;
$$;

-- Order count for AOV metric
create or replace function public.pl_order_count(p_from date, p_to date)
returns bigint language sql stable security definer as $$
  select count(*)
  from public.orders
  where status not in ('returned', 'cancelled', 'deleted')
    and deleted_at is null
    and created_at::date >= p_from
    and created_at::date <= p_to;
$$;

-- Drop old v1 functions replaced by the above
drop function if exists public.accounting_revenue(date, date);
drop function if exists public.accounting_cogs(date, date);
drop function if exists public.accounting_order_count(date, date);
