-- P&L revenue recognition: count sales when orders are DELIVERED (payment
-- received), not when they are placed — aligned with dashboard "Revenue
-- (delivered)" and COD reality.

create or replace function public.pl_order_delivered_at(p_order_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select min(s.delivered_at)
      from public.shipments s
      where s.order_id = p_order_id
        and s.status = 'delivered'
        and s.delivered_at is not null
    ),
    (
      select o.created_at
      from public.orders o
      where o.id = p_order_id
        and o.status = 'delivered'
    )
  );
$$;

comment on function public.pl_order_delivered_at(uuid) is
  'First delivery timestamp for an order (shipment.delivered_at, else created_at when status=delivered).';

-- Step 1: Net revenue — delivered in period only.
create or replace function public.pl_net_revenue(p_from date, p_to date)
returns table (
  gross_sales      numeric,
  total_discounts  numeric,
  total_refunds    numeric,
  net_revenue      numeric
) language sql stable security definer set search_path = public as $$
  select
    coalesce(sum(o.subtotal), 0),
    coalesce(sum(o.discount), 0),
    coalesce(sum(o.refund_amount), 0),
    coalesce(sum(
      case when o.status in ('returned', 'refunded') then 0
           else coalesce(o.subtotal, 0) - coalesce(o.discount, 0) - coalesce(o.refund_amount, 0)
      end), 0)
  from public.orders o
  where o.status not in ('cancelled', 'failed_attempt')
    and o.deleted_at is null
    and public.pl_order_delivered_at(o.id) is not null
    and public.pl_order_delivered_at(o.id)::date >= p_from
    and public.pl_order_delivered_at(o.id)::date <= p_to;
$$;

-- Step 2: COGS — same delivered-in-period orders whose goods were kept.
create or replace function public.pl_cogs(p_from date, p_to date)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(oi.quantity * coalesce(oi.unit_cost, v.avg_cost, v.cost, 0)), 0)
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  left join public.variants v on v.id = oi.variant_id
  where o.status not in ('cancelled', 'failed_attempt', 'returned', 'refunded')
    and o.deleted_at is null
    and public.pl_order_delivered_at(o.id) is not null
    and public.pl_order_delivered_at(o.id)::date >= p_from
    and public.pl_order_delivered_at(o.id)::date <= p_to;
$$;

-- Order count for AOV — delivered in period.
create or replace function public.pl_order_count(p_from date, p_to date)
returns bigint language sql stable security definer set search_path = public as $$
  select count(*)
  from public.orders o
  where o.status not in ('cancelled', 'failed_attempt', 'returned', 'refunded')
    and o.deleted_at is null
    and public.pl_order_delivered_at(o.id) is not null
    and public.pl_order_delivered_at(o.id)::date >= p_from
    and public.pl_order_delivered_at(o.id)::date <= p_to;
$$;

-- Per-order operating costs attach to the same delivered-in-period cohort.
create or replace function public.pl_outbound_logistics(p_from date, p_to date)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(o.delivery_charge_paid), 0)
  from public.orders o
  where o.deleted_at is null
    and public.pl_order_delivered_at(o.id) is not null
    and public.pl_order_delivered_at(o.id)::date >= p_from
    and public.pl_order_delivered_at(o.id)::date <= p_to;
$$;

create or replace function public.pl_pps_fees(p_from date, p_to date)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(o.pps_fee), 0)
  from public.orders o
  where o.deleted_at is null
    and public.pl_order_delivered_at(o.id) is not null
    and public.pl_order_delivered_at(o.id)::date >= p_from
    and public.pl_order_delivered_at(o.id)::date <= p_to;
$$;

create or replace function public.pl_commissions(p_from date, p_to date)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(o.sales_commission), 0)
  from public.orders o
  where o.deleted_at is null
    and public.pl_order_delivered_at(o.id) is not null
    and public.pl_order_delivered_at(o.id)::date >= p_from
    and public.pl_order_delivered_at(o.id)::date <= p_to;
$$;
