-- =============================================================================
-- Migration 16: order_number sequence for manual order creation (spec 6.2)
-- =============================================================================

create sequence if not exists public.orders_hub_number_seq start with 1001;

create or replace function public.generate_order_number()
returns text
language sql
security definer
set search_path = public
as $$
  select 'HUB-' || nextval('public.orders_hub_number_seq')::text;
$$;

comment on function public.generate_order_number() is
  'Returns the next "HUB-1001"-style order number for manually created orders (spec 6.2). Shopify orders keep their own order.name.';

grant execute on function public.generate_order_number() to authenticated;
