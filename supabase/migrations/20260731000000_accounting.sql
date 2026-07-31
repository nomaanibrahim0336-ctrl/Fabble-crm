-- Expenses ledger for operational cost tracking.
-- P&L is derived at query time: revenue from shipments.cod_amount (delivered),
-- COGS from order_items x variants.cost, and total_expenses from this table.
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in (
    'operational', 'courier', 'ads', 'packaging', 'salaries', 'rent', 'utilities', 'other'
  )),
  amount numeric(12,2) not null check (amount > 0),
  description text not null,
  expense_date date not null default current_date,
  reference text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index expenses_date_idx on public.expenses (expense_date desc);
create index expenses_category_date_idx on public.expenses (category, expense_date desc);

create trigger trg_expenses_updated_at
  before update on public.expenses
  for each row execute function public.set_updated_at();

alter table public.expenses enable row level security;

-- Any active user can view expenses.
create policy "expenses_select_active" on public.expenses
  for select to authenticated
  using (public.is_active_user());

-- Owner/manager only for create, update, delete.
create policy "expenses_write_managers" on public.expenses
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- Revenue: sum COD collected from delivered orders within a date range.
-- Filters on orders.updated_at (delivery date proxy) and shipments.cod_amount.
create or replace function public.accounting_revenue(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(s.cod_amount), 0)
  from public.shipments s
  join public.orders o on o.id = s.order_id
  where o.status = 'delivered'
    and o.updated_at::date >= p_from
    and o.updated_at::date <= p_to
    and s.cod_amount > 0;
$$;

-- COGS: sum (quantity × variant unit cost) for delivered orders in date range.
-- Variants with no cost set are counted as 0 (coalesce).
create or replace function public.accounting_cogs(p_from date, p_to date)
returns numeric language sql stable security definer as $$
  select coalesce(sum(oi.quantity * coalesce(v.cost, 0)), 0)
  from public.order_items oi
  join public.variants v on v.id = oi.variant_id
  join public.orders o on o.id = oi.order_id
  where o.status = 'delivered'
    and o.updated_at::date >= p_from
    and o.updated_at::date <= p_to;
$$;

-- Delivered order count within a date range (for the P&L summary card).
create or replace function public.accounting_order_count(p_from date, p_to date)
returns bigint language sql stable security definer as $$
  select count(distinct o.id)
  from public.orders o
  where o.status = 'delivered'
    and o.updated_at::date >= p_from
    and o.updated_at::date <= p_to;
$$;
