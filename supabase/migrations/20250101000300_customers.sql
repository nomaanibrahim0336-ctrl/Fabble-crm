-- =============================================================================
-- Migration 4: CRM core (spec 4.3) — customers
-- =============================================================================
-- Phone number is the master identity key (E.164, +92...). Every ingestion
-- point normalizes the phone and merges into one customer record.

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  phone text,                       -- E.164 normalized: +92XXXXXXXXXX (PRIMARY identity key)
  phone_secondary text,
  full_name text,
  email text,
  city text,
  address text,
  shopify_customer_id text,
  manychat_subscriber_id text,
  wa_id text,                       -- WhatsApp ID
  instagram_username text,
  facebook_psid text,
  source text,                      -- 'shopify','instagram_dm','whatsapp','facebook','manual'
  tags text[],
  total_orders int not null default 0,
  total_spent numeric(12,2) not null default 0,
  total_returned int not null default 0,   -- COD return count (risk scoring)
  cod_risk_score text
    check (cod_risk_score in ('low', 'medium', 'high', 'blocked')),
  notes text,
  last_order_at timestamptz,
  last_contact_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.customers is
  'Unified customer profile. Phone (E.164) is the master identity key: Shopify, WhatsApp, ManyChat and courier identities all collapse into one row (spec 4.3).';
comment on column public.customers.cod_risk_score is
  'COD risk engine output: high if returns >= 2 or refusal on last order; blocked = manual flag that blocks new orders (spec 6.3).';

-- Idempotent identity key (spec 13.1): unique only when a phone is present.
create unique index customers_phone_unique_idx
  on public.customers (phone)
  where phone is not null;

-- Channel-identity lookups used by the identity-resolution merge path.
create index customers_shopify_customer_id_idx on public.customers (shopify_customer_id)
  where shopify_customer_id is not null;
create index customers_wa_id_idx on public.customers (wa_id)
  where wa_id is not null;
create index customers_manychat_subscriber_id_idx on public.customers (manychat_subscriber_id)
  where manychat_subscriber_id is not null;
create index customers_facebook_psid_idx on public.customers (facebook_psid)
  where facebook_psid is not null;
create index customers_city_idx on public.customers (city);
create index customers_last_order_at_idx on public.customers (last_order_at desc);

create trigger trg_customers_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();

alter table public.customers enable row level security;
