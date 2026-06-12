-- =============================================================================
-- Migration 21: Checkouts (spec 5.6 #3) — abandoned cart detection
-- =============================================================================

create table public.checkouts (
  id uuid primary key default gen_random_uuid(),
  shopify_checkout_id text unique not null,
  cart_token text,
  email text,
  phone text,
  customer_id uuid references public.customers (id),
  total numeric(12,2),
  currency text,
  line_items jsonb default '[]',
  abandoned_checkout_url text,
  attribution jsonb,                  -- {utm_source, utm_campaign, ad_id, fb_campaign_id}
  shopify_created_at timestamptz,
  shopify_updated_at timestamptz,
  completed_at timestamptz,           -- set when the checkout converts to an order
  recovery_sent_at timestamptz,       -- set once `cart.abandoned` has fired for this checkout
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.checkouts is
  'Shopify checkouts/create|update events, used to detect abandoned carts (spec 5.6 #3 / 6.8 recipe 7): completed_at is null, has an email or phone, and shopify_updated_at is >2h old.';

create index checkouts_completed_at_idx on public.checkouts (completed_at);
create index checkouts_recovery_sent_at_idx on public.checkouts (recovery_sent_at);
create index checkouts_shopify_updated_at_idx on public.checkouts (shopify_updated_at);
create index checkouts_customer_id_idx on public.checkouts (customer_id);

create trigger trg_checkouts_updated_at
  before update on public.checkouts
  for each row execute function public.set_updated_at();

alter table public.checkouts enable row level security;

create policy "checkouts_select_active" on public.checkouts
  for select to authenticated
  using (public.is_active_user());
