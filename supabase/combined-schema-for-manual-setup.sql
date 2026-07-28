-- ============================================================
-- Fabble CRM -- combined database setup script
-- ============================================================
-- Auto-generated convenience file: this is every file in
-- supabase/migrations/ (in order), concatenated into one script
-- so it can be pasted into the Supabase Dashboard's SQL Editor
-- in a single run -- no command line or Supabase CLI needed.
--
-- supabase/migrations/*.sql remains the source of truth for the
-- schema going forward (this file is a snapshot for first-time
-- manual setup only; regenerate it if you add new migrations
-- and want an updated combined copy).
-- ============================================================


-- ---- 20250101000000_extensions_and_helpers.sql ----
-- =============================================================================
-- Migration 1: Extensions + shared helper functions
-- =============================================================================
-- gen_random_uuid() is built into Postgres 13+, but pgcrypto is enabled
-- explicitly so the rest of the schema never depends on the server default.

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- updated_at maintenance
-- Applied as a BEFORE UPDATE trigger to every table that has an updated_at
-- column. Keeps updated_at accurate regardless of the writer (API, worker,
-- SQL console).
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

comment on function public.set_updated_at() is
  'BEFORE UPDATE trigger function: stamps updated_at = now() on every row update.';

-- ---- 20250101000100_profiles_audit_log.sql ----
-- =============================================================================
-- Migration 2: Identity & access (spec 4.1) — profiles, audit_log
-- + RBAC helper functions used by all RLS policies (spec section 7)
-- =============================================================================

-- Users live in Supabase Auth (auth.users); profiles holds app-level identity.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  role text not null default 'viewer'
    check (role in ('owner', 'manager', 'agent', 'viewer')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.profiles is
  'App profile per auth.users row. role drives RBAC (spec section 7).';

create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Append-only audit trail. No updated_at: rows are never updated.
-- user_id intentionally has no FK so system/worker actions (no profile) and
-- entries for deleted users are preserved.
create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  action text not null,            -- 'order.status_changed', 'courier.booked', ...
  entity_type text,
  entity_id uuid,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);

comment on table public.audit_log is
  'Append-only audit trail of every write to orders, inventory, ads, integrations, COD settlement (spec section 9.6).';

create index audit_log_entity_idx on public.audit_log (entity_type, entity_id);
create index audit_log_user_id_idx on public.audit_log (user_id);
create index audit_log_created_at_idx on public.audit_log (created_at desc);

-- Lock both tables down immediately; policies arrive in the final migration.
alter table public.profiles enable row level security;
alter table public.audit_log enable row level security;

-- -----------------------------------------------------------------------------
-- RBAC helpers
-- SECURITY DEFINER so reading profiles inside a profiles RLS policy does not
-- recurse. STABLE so the planner caches the result per statement.
-- Returns NULL for deactivated users, unauthenticated calls, and the service
-- role (auth.uid() is NULL there) — service-role access bypasses RLS anyway.
-- -----------------------------------------------------------------------------
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role
  from public.profiles
  where id = auth.uid()
    and is_active = true;
$$;

comment on function public.current_user_role() is
  'Role of the calling user from profiles (NULL if inactive/unauthenticated). SECURITY DEFINER to avoid recursive RLS.';

create or replace function public.has_role(allowed text[])
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(public.current_user_role() = any (allowed), false);
$$;

comment on function public.has_role(text[]) is
  'True when the calling user is active and their role is in the allowed list.';

create or replace function public.is_active_user()
returns boolean
language sql
stable
set search_path = public
as $$
  select public.current_user_role() is not null;
$$;

comment on function public.is_active_user() is
  'True when the caller has an active profile (any role). Used for read policies.';

-- Helpers are evaluated inside RLS policies for any logged-in user.
grant execute on function public.current_user_role() to authenticated;
grant execute on function public.has_role(text[]) to authenticated;
grant execute on function public.is_active_user() to authenticated;

-- ---- 20250101000200_integrations_webhook_events.sql ----
-- =============================================================================
-- Migration 3: Integrations credential vault + raw webhook log (spec 4.2)
-- =============================================================================

create table public.integrations (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in
    ('shopify', 'meta_ads', 'whatsapp', 'manychat',
     'leopards', 'tcs', 'postex', 'trax', 'website')),
  display_name text,
  status text not null default 'disconnected'
    check (status in ('connected', 'disconnected', 'error', 'expired')),
  auth_type text check (auth_type in ('oauth2', 'api_key', 'token')),
  credentials_encrypted bytea not null,        -- AES-256-GCM encrypted JSON (spec 9.1)
  scopes text[],
  external_account_id text,                    -- shop domain / ad account id / WABA id
  token_expires_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  connected_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.integrations is
  'Credential vault: one row per connected provider. credentials_encrypted is AES-256-GCM ciphertext, decrypted only in worker/API runtime.';
comment on column public.integrations.credentials_encrypted is
  'AES-256-GCM encrypted JSON (key from CREDENTIALS_ENC_KEY env, unique IV per record). Never exposed to the frontend.';

create index integrations_provider_idx on public.integrations (provider);

create trigger trg_integrations_updated_at
  before update on public.integrations
  for each row execute function public.set_updated_at();

-- Every inbound webhook is stored raw before processing (replayable, debuggable).
-- Rows transition received -> processing -> processed/failed/skipped, so the
-- table keeps updated_at despite being log-like.
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  topic text,                                  -- 'orders/create', 'messages', ...
  external_id text,                            -- provider event id for idempotency
  payload jsonb not null,
  signature_valid boolean,
  status text not null default 'received'
    check (status in ('received', 'processing', 'processed', 'failed', 'skipped')),
  error text,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, external_id)               -- idempotency guard (spec 9.3)
);

comment on table public.webhook_events is
  'Raw inbound webhook store. UNIQUE (provider, external_id) makes duplicate deliveries no-ops. Retained 90 days (spec 9.7).';

create index webhook_events_status_created_idx on public.webhook_events (status, created_at);
create index webhook_events_provider_topic_idx on public.webhook_events (provider, topic);

create trigger trg_webhook_events_updated_at
  before update on public.webhook_events
  for each row execute function public.set_updated_at();

alter table public.integrations enable row level security;
alter table public.webhook_events enable row level security;

-- ---- 20250101000300_customers.sql ----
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

-- ---- 20250101000400_catalog_inventory.sql ----
-- =============================================================================
-- Migration 5: Catalog & inventory (spec 4.4)
-- products, variants, locations, inventory_levels, inventory_movements
-- =============================================================================

create table public.products (
  id uuid primary key default gen_random_uuid(),
  shopify_product_id text unique,
  title text,
  status text,                      -- active/draft/archived (mirrors Shopify)
  product_type text,
  vendor text,
  image_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.products is
  'Catalog synced from Shopify (products/create|update webhooks + backfill).';

create index products_status_idx on public.products (status);

create trigger trg_products_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

create table public.variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references public.products (id) on delete cascade,
  shopify_variant_id text unique,
  sku text,
  option1 text,                     -- color
  option2 text,                     -- size
  price numeric(12,2),
  cost numeric(12,2),               -- for profit calc
  barcode text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index variants_product_id_idx on public.variants (product_id);
create index variants_sku_idx on public.variants (sku) where sku is not null;

create trigger trg_variants_updated_at
  before update on public.variants
  for each row execute function public.set_updated_at();

create table public.locations (
  id uuid primary key default gen_random_uuid(),
  shopify_location_id text,
  name text not null,               -- 'Warehouse', 'Shop'
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_locations_updated_at
  before update on public.locations
  for each row execute function public.set_updated_at();

create table public.inventory_levels (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.variants (id) on delete cascade,
  location_id uuid not null references public.locations (id) on delete cascade,
  available int not null default 0,
  committed int not null default 0,     -- reserved by unfulfilled orders
  reorder_point int default 10,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (variant_id, location_id)
);

comment on table public.inventory_levels is
  'Stock per variant per location. Writers must use SELECT ... FOR UPDATE inside a transaction to avoid race conditions (spec 13.7).';

create index inventory_levels_location_id_idx on public.inventory_levels (location_id);

create trigger trg_inventory_levels_updated_at
  before update on public.inventory_levels
  for each row execute function public.set_updated_at();

-- Append-only stock movement ledger. No updated_at: rows are never updated.
create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid references public.variants (id),
  location_id uuid references public.locations (id),
  delta int not null,
  reason text,          -- 'sale','return','restock','correction','damage'
  reference_type text,  -- 'order','shipment','manual'
  reference_id uuid,
  user_id uuid,         -- no FK: system/worker movements have no profile
  created_at timestamptz not null default now()
);

comment on table public.inventory_movements is
  'Append-only audit of every stock change. Reason is mandatory in the UI; reference links back to the order/shipment that caused it.';

create index inventory_movements_variant_idx
  on public.inventory_movements (variant_id, created_at desc);
create index inventory_movements_reference_idx
  on public.inventory_movements (reference_type, reference_id);

alter table public.products enable row level security;
alter table public.variants enable row level security;
alter table public.locations enable row level security;
alter table public.inventory_levels enable row level security;
alter table public.inventory_movements enable row level security;

-- ---- 20250101000500_orders.sql ----
-- =============================================================================
-- Migration 6: Orders (spec 4.5) — orders, order_items, order_timeline
-- =============================================================================

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text unique,           -- HUB-1001 (internal)
  shopify_order_id text unique,
  customer_id uuid references public.customers (id),
  channel text check (channel in
    ('shopify', 'instagram_dm', 'whatsapp', 'facebook', 'manual')),
  status text not null default 'new' check (status in (
    'new',              -- just received
    'confirming',       -- WhatsApp/call confirmation in progress
    'confirmed',        -- customer confirmed COD
    'packed',
    'booked',           -- CN generated with courier
    'in_transit',
    'out_for_delivery',
    'delivered',
    'failed_attempt',
    'returning',
    'returned',
    'cancelled',
    'refunded'
  )),
  payment_method text check (payment_method in
    ('cod', 'bank_transfer', 'card', 'easypaisa', 'jazzcash')),
  payment_status text not null default 'pending' check (payment_status in
    ('pending', 'paid', 'cod_collected', 'refunded')),
  subtotal numeric(12,2),
  shipping_fee numeric(12,2),
  discount numeric(12,2) not null default 0,
  total numeric(12,2),
  shipping_name text,
  shipping_phone text,
  shipping_address text,
  shipping_city text,
  confirmation_method text,           -- 'whatsapp_auto','call','manual'
  confirmed_at timestamptz,
  attribution jsonb,                  -- {utm_source, utm_campaign, ad_id, fb_campaign_id}
  internal_notes text,
  cancelled_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.orders is
  'Full COD lifecycle. Status transitions are guarded in the API layer; inventory commits on confirmed, deducts on booked, restocks on returned/cancelled (spec 6.2).';
comment on column public.orders.attribution is
  'Marketing attribution captured from Shopify landing_site / ManyChat ref: {utm_source, utm_campaign, ad_id, fb_campaign_id}. Powers True ROAS.';

create index orders_customer_id_idx on public.orders (customer_id);
create index orders_status_idx on public.orders (status);
create index orders_channel_idx on public.orders (channel);
create index orders_created_at_idx on public.orders (created_at desc);
create index orders_shipping_city_idx on public.orders (shipping_city);
create index orders_shipping_phone_idx on public.orders (shipping_phone);

create trigger trg_orders_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  variant_id uuid references public.variants (id),
  title text,
  sku text,
  quantity int not null default 1,
  unit_price numeric(12,2),
  total numeric(12,2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index order_items_order_id_idx on public.order_items (order_id);
create index order_items_variant_id_idx on public.order_items (variant_id);

create trigger trg_order_items_updated_at
  before update on public.order_items
  for each row execute function public.set_updated_at();

-- Append-only per-order event feed. No updated_at: rows are never updated.
create table public.order_timeline (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  event text not null,                -- 'status_changed','note_added','whatsapp_sent','courier_update'
  detail jsonb,
  actor text,                         -- 'system','webhook','user:<id>'
  created_at timestamptz not null default now()
);

comment on table public.order_timeline is
  'Append-only event feed rendered on the order detail page (spec 4.5 / 6.2).';

create index order_timeline_order_id_idx
  on public.order_timeline (order_id, created_at);

alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_timeline enable row level security;

-- ---- 20250101000600_shipments.sql ----
-- =============================================================================
-- Migration 7: Shipments / courier (spec 4.6)
-- =============================================================================

create table public.shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id),
  courier text not null check (courier in
    ('leopards', 'tcs', 'postex', 'trax', 'mnp', 'other')),
  cn_number text,                     -- consignment / tracking number
  label_url text,                     -- stored PDF in Supabase Storage
  cod_amount numeric(12,2),
  weight_grams int,
  pieces int not null default 1,
  status text,                        -- normalized: booked, picked, in_transit,
                                      -- out_for_delivery, delivered, failed_attempt,
                                      -- return_initiated, returned, lost
  status_raw text,                    -- courier's raw status string
  delivered_at timestamptz,
  returned_at timestamptz,
  cod_settled boolean not null default false,  -- courier paid us the COD cash
  cod_settled_at timestamptz,
  tracking_history jsonb not null default '[]',
  last_polled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.shipments is
  'One row per courier booking. status is the normalized enum; status_raw keeps the courier wording. cod_settled drives the COD reconciliation screen (spec 5.5).';
comment on column public.shipments.cod_amount is
  'Must equal orders.total at booking time — validated in the API before booking (spec 13.6).';

create index shipments_cn_number_idx on public.shipments (cn_number);
create index shipments_order_id_idx on public.shipments (order_id);
create index shipments_status_idx on public.shipments (status);
-- COD reconciliation working set: delivered & unsettled per courier.
create index shipments_cod_unsettled_idx on public.shipments (courier)
  where cod_settled = false and status = 'delivered';

create trigger trg_shipments_updated_at
  before update on public.shipments
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- COD settlement marking is owner/manager only (spec section 7), but the rest
-- of the shipment row is writable by agents (book courier). RLS is row-level,
-- not column-level, so this trigger enforces the column-level rule.
-- Service role / worker calls have auth.uid() = NULL and are exempt.
-- -----------------------------------------------------------------------------
create or replace function public.enforce_cod_settlement_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.cod_settled is distinct from old.cod_settled
      or new.cod_settled_at is distinct from old.cod_settled_at)
     and auth.uid() is not null
     and not public.has_role(array['owner', 'manager'])
  then
    raise exception 'Only owner or manager can change COD settlement fields'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on function public.enforce_cod_settlement_role() is
  'Column-level guard: cod_settled / cod_settled_at may only be changed by owner/manager (or service role).';

create trigger trg_shipments_cod_settlement_guard
  before update on public.shipments
  for each row execute function public.enforce_cod_settlement_role();

alter table public.shipments enable row level security;

-- ---- 20250101000700_conversations_messages.sql ----
-- =============================================================================
-- Migration 8: Unified inbox (spec 4.7) — conversations, messages
-- =============================================================================

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers (id),
  channel text not null check (channel in
    ('whatsapp', 'instagram', 'facebook', 'manychat')),
  external_thread_id text not null,   -- wa_id / PSID / subscriber id
  status text not null default 'open'
    check (status in ('open', 'pending', 'resolved', 'snoozed')),
  assigned_to uuid references public.profiles (id) on delete set null,
  last_message_at timestamptz,
  last_message_preview text,
  unread_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (channel, external_thread_id)
);

comment on table public.conversations is
  'One thread per channel identity. UNIQUE (channel, external_thread_id) lets webhook handlers upsert idempotently (spec 4.7).';

create index conversations_customer_id_idx on public.conversations (customer_id);
create index conversations_assigned_to_idx on public.conversations (assigned_to);
create index conversations_inbox_list_idx
  on public.conversations (status, last_message_at desc);

create trigger trg_conversations_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  sender text,                        -- 'customer','agent:<id>','bot','automation'
  type text,                          -- 'text','image','template','audio','order_card'
  body text,
  media_url text,                     -- Supabase Storage URL (Meta media URLs expire, spec 13.3)
  external_message_id text unique,    -- idempotency
  status text,                        -- sent/delivered/read/failed
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.messages is
  'Unified inbox messages. external_message_id UNIQUE makes duplicate webhook deliveries no-ops. Delivery receipts update status via the worker.';

create index messages_conversation_id_idx
  on public.messages (conversation_id, sent_at);

create trigger trg_messages_updated_at
  before update on public.messages
  for each row execute function public.set_updated_at();

alter table public.conversations enable row level security;
alter table public.messages enable row level security;

-- ---- 20250101000800_marketing.sql ----
-- =============================================================================
-- Migration 9: Marketing (spec 4.8)
-- ad_accounts, campaigns, ad_insights_daily, manychat_flows, wa_templates
-- =============================================================================

create table public.ad_accounts (
  id uuid primary key default gen_random_uuid(),
  integration_id uuid references public.integrations (id) on delete set null,
  meta_ad_account_id text unique,     -- act_XXXXXXXX
  name text,
  currency text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_ad_accounts_updated_at
  before update on public.ad_accounts
  for each row execute function public.set_updated_at();

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  ad_account_id uuid references public.ad_accounts (id) on delete cascade,
  meta_campaign_id text unique,
  name text,
  objective text,
  status text,                        -- ACTIVE/PAUSED/ARCHIVED (Meta values)
  daily_budget numeric(12,2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index campaigns_ad_account_id_idx on public.campaigns (ad_account_id);
create index campaigns_status_idx on public.campaigns (status);

create trigger trg_campaigns_updated_at
  before update on public.campaigns
  for each row execute function public.set_updated_at();

-- Upserted by the meta-insights-sync job; keyed on (date, level, meta_object_id).
create table public.ad_insights_daily (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  level text not null check (level in ('campaign', 'adset', 'ad')),
  meta_object_id text not null,
  campaign_id uuid references public.campaigns (id) on delete set null,
  spend numeric(12,2),
  impressions bigint,
  clicks int,
  ctr numeric(6,3),
  cpm numeric(10,2),
  purchases int,                      -- pixel purchases
  purchase_value numeric(12,2),
  messaging_conversations int,        -- for DM campaigns
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (date, level, meta_object_id)
);

comment on table public.ad_insights_daily is
  'Daily Meta insights per campaign/adset/ad. Joined with orders.attribution for True ROAS (delivered revenue vs spend, spec 5.2).';

create index ad_insights_daily_campaign_idx
  on public.ad_insights_daily (campaign_id, date);

create trigger trg_ad_insights_daily_updated_at
  before update on public.ad_insights_daily
  for each row execute function public.set_updated_at();

create table public.manychat_flows (
  id uuid primary key default gen_random_uuid(),
  manychat_flow_id text unique,
  name text,
  channel text,                       -- instagram/facebook/whatsapp
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_manychat_flows_updated_at
  before update on public.manychat_flows
  for each row execute function public.set_updated_at();

create table public.wa_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  language text,                      -- 'en','ur'
  category text,                      -- 'UTILITY','MARKETING'
  body text,
  variables text[],                   -- ['customer_name','order_number','total']
  meta_template_id text,
  status text,                        -- APPROVED/PENDING/REJECTED
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.wa_templates is
  'WhatsApp message templates mirrored from the WABA. status tracks Meta approval; only APPROVED templates are sendable outside the 24h window.';

create index wa_templates_name_idx on public.wa_templates (name);
create index wa_templates_status_idx on public.wa_templates (status);

create trigger trg_wa_templates_updated_at
  before update on public.wa_templates
  for each row execute function public.set_updated_at();

alter table public.ad_accounts enable row level security;
alter table public.campaigns enable row level security;
alter table public.ad_insights_daily enable row level security;
alter table public.manychat_flows enable row level security;
alter table public.wa_templates enable row level security;

-- ---- 20250101000900_automations.sql ----
-- =============================================================================
-- Migration 10: Automations (spec 4.9) — automation_rules, automation_runs
-- =============================================================================

create table public.automation_rules (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  "trigger" text not null,  -- 'order.created','order.confirmed','shipment.delivered',
                            -- 'shipment.failed_attempt','cart.abandoned','order.no_confirmation_24h'
  conditions jsonb,         -- {"channel":"shopify","city_in":["Karachi","Lahore"]}
  actions jsonb,            -- [{"type":"send_wa_template","template":"order_confirm","delay_min":0}]
  is_active boolean not null default true,
  run_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.automation_rules is
  'Trigger -> conditions -> actions rules evaluated by the automation-engine worker (spec 4.9 / 6.8).';

create index automation_rules_trigger_idx
  on public.automation_rules ("trigger")
  where is_active = true;

create trigger trg_automation_rules_updated_at
  before update on public.automation_rules
  for each row execute function public.set_updated_at();

-- Append-only run log. No updated_at: rows are written once by the worker.
create table public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid references public.automation_rules (id) on delete cascade,
  entity_id uuid,           -- the order/shipment/checkout the rule fired for
  status text check (status in ('success', 'failed', 'skipped')),
  detail jsonb,
  created_at timestamptz not null default now()
);

comment on table public.automation_runs is
  'Append-only execution log per rule, rendered in the rule run-log UI (spec 6.8).';

create index automation_runs_rule_id_idx
  on public.automation_runs (rule_id, created_at desc);
create index automation_runs_entity_id_idx on public.automation_runs (entity_id);

alter table public.automation_rules enable row level security;
alter table public.automation_runs enable row level security;

-- ---- 20250101001000_rls_policies.sql ----
-- =============================================================================
-- Migration 11: Row Level Security policies for all tables
-- =============================================================================
-- Implements the spec section 7 capability matrix:
--
--   Capability                          owner  manager  agent  viewer
--   View dashboard/orders                 x      x        x      x
--   Confirm/edit orders, book courier     x      x        x
--   Inbox send                            x      x        x
--   Inventory adjust                      x      x
--   Meta Ads write (pause/budget)         x      x
--   Automations edit                      x      x
--   Integrations connect/disconnect       x
--   COD settlement marking                x      x
--   Team management                       x
--
-- Conventions:
-- * Reads ("View dashboard/orders") are granted to every ACTIVE profile via
--   public.is_active_user(); a deactivated profile loses all access at once.
-- * Writes check public.has_role(...) (SECURITY DEFINER lookup of
--   profiles.role — no recursive RLS).
-- * The worker uses the service-role key, which bypasses RLS entirely, so
--   webhook/sync/automation writes need no policies here.
-- * Tables with NO write policy for a verb (e.g. updates on audit_log) deny
--   that verb to all end users by default — that is intentional.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- profiles — team management is owner-only (spec 7).
-- Deactivated users can still read their own row (so the UI can explain why
-- they are locked out); everything else requires an active profile.
-- -----------------------------------------------------------------------------
create policy "profiles_select_active_or_self" on public.profiles
  for select to authenticated
  using (public.is_active_user() or id = auth.uid());

create policy "profiles_insert_owner" on public.profiles
  for insert to authenticated
  with check (public.has_role(array['owner']));

create policy "profiles_update_owner" on public.profiles
  for update to authenticated
  using (public.has_role(array['owner']))
  with check (public.has_role(array['owner']));

create policy "profiles_delete_owner" on public.profiles
  for delete to authenticated
  using (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- audit_log — append-only. Any active user (or the system acting as them) may
-- insert their own entries; only owner/manager may read. No update/delete.
-- -----------------------------------------------------------------------------
create policy "audit_log_select_managers" on public.audit_log
  for select to authenticated
  using (public.has_role(array['owner', 'manager']));

create policy "audit_log_insert_active" on public.audit_log
  for insert to authenticated
  with check (
    public.is_active_user()
    and (user_id is null or user_id = auth.uid())
  );

-- -----------------------------------------------------------------------------
-- integrations — credential vault. Whole table is owner-only: even though
-- credentials_encrypted is ciphertext, non-owners get nothing.
-- (Refinement later: a status-only view for managers on the Settings page.)
-- -----------------------------------------------------------------------------
create policy "integrations_select_owner" on public.integrations
  for select to authenticated
  using (public.has_role(array['owner']));

create policy "integrations_insert_owner" on public.integrations
  for insert to authenticated
  with check (public.has_role(array['owner']));

create policy "integrations_update_owner" on public.integrations
  for update to authenticated
  using (public.has_role(array['owner']))
  with check (public.has_role(array['owner']));

create policy "integrations_delete_owner" on public.integrations
  for delete to authenticated
  using (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- webhook_events — written only by the worker (service role). Owner/manager
-- may read for the System Health / debugging screens.
-- -----------------------------------------------------------------------------
create policy "webhook_events_select_managers" on public.webhook_events
  for select to authenticated
  using (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- customers — CRM is operational data: everyone reads, agents and up create
-- and edit (DM orders require creating customers), managers and up delete.
-- -----------------------------------------------------------------------------
create policy "customers_select_active" on public.customers
  for select to authenticated
  using (public.is_active_user());

create policy "customers_insert_ops" on public.customers
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "customers_update_ops" on public.customers
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "customers_delete_managers" on public.customers
  for delete to authenticated
  using (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Catalog (products / variants / locations) — synced from Shopify by the
-- worker; manual catalog edits are manager-level.
-- -----------------------------------------------------------------------------
create policy "products_select_active" on public.products
  for select to authenticated
  using (public.is_active_user());

create policy "products_write_managers" on public.products
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "variants_select_active" on public.variants
  for select to authenticated
  using (public.is_active_user());

create policy "variants_write_managers" on public.variants
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "locations_select_active" on public.locations
  for select to authenticated
  using (public.is_active_user());

create policy "locations_write_managers" on public.locations
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Inventory — "Inventory adjust" is owner/manager (spec 7). Movements ledger
-- is append-only: insert by owner/manager, never updated or deleted.
-- -----------------------------------------------------------------------------
create policy "inventory_levels_select_active" on public.inventory_levels
  for select to authenticated
  using (public.is_active_user());

create policy "inventory_levels_write_managers" on public.inventory_levels
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "inventory_movements_select_active" on public.inventory_movements
  for select to authenticated
  using (public.is_active_user());

create policy "inventory_movements_insert_managers" on public.inventory_movements
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Orders — "Confirm/edit orders, book courier" includes agents (spec 7).
-- Hard deletes are owner-only (cancellation is a status change, not a delete).
-- order_timeline is append-only.
-- -----------------------------------------------------------------------------
create policy "orders_select_active" on public.orders
  for select to authenticated
  using (public.is_active_user());

create policy "orders_insert_ops" on public.orders
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "orders_update_ops" on public.orders
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "orders_delete_owner" on public.orders
  for delete to authenticated
  using (public.has_role(array['owner']));

create policy "order_items_select_active" on public.order_items
  for select to authenticated
  using (public.is_active_user());

create policy "order_items_write_ops" on public.order_items
  for all to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "order_timeline_select_active" on public.order_timeline
  for select to authenticated
  using (public.is_active_user());

create policy "order_timeline_insert_ops" on public.order_timeline
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

-- -----------------------------------------------------------------------------
-- Shipments — booking is agent-level; cod_settled/cod_settled_at changes are
-- restricted to owner/manager by the trg_shipments_cod_settlement_guard
-- trigger (RLS cannot express column-level rules).
-- -----------------------------------------------------------------------------
create policy "shipments_select_active" on public.shipments
  for select to authenticated
  using (public.is_active_user());

create policy "shipments_insert_ops" on public.shipments
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "shipments_update_ops" on public.shipments
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "shipments_delete_owner" on public.shipments
  for delete to authenticated
  using (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- Inbox — "Inbox send" includes agents (spec 7). Conversation metadata
-- (assignment, status, unread) is agent-writable; message status receipts are
-- written by the worker.
-- -----------------------------------------------------------------------------
create policy "conversations_select_active" on public.conversations
  for select to authenticated
  using (public.is_active_user());

create policy "conversations_insert_ops" on public.conversations
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "conversations_update_ops" on public.conversations
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "messages_select_active" on public.messages
  for select to authenticated
  using (public.is_active_user());

create policy "messages_insert_ops" on public.messages
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

-- -----------------------------------------------------------------------------
-- Marketing — "Meta Ads write (pause/budget)" is owner/manager (spec 7).
-- ad_insights_daily is worker-written only: read-only for all end users.
-- -----------------------------------------------------------------------------
create policy "ad_accounts_select_active" on public.ad_accounts
  for select to authenticated
  using (public.is_active_user());

create policy "ad_accounts_write_managers" on public.ad_accounts
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "campaigns_select_active" on public.campaigns
  for select to authenticated
  using (public.is_active_user());

create policy "campaigns_write_managers" on public.campaigns
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "ad_insights_daily_select_active" on public.ad_insights_daily
  for select to authenticated
  using (public.is_active_user());

create policy "manychat_flows_select_active" on public.manychat_flows
  for select to authenticated
  using (public.is_active_user());

create policy "manychat_flows_write_managers" on public.manychat_flows
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "wa_templates_select_active" on public.wa_templates
  for select to authenticated
  using (public.is_active_user());

create policy "wa_templates_write_managers" on public.wa_templates
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Automations — "Automations edit" is owner/manager (spec 7). Run log is
-- readable by everyone (rule debugging) and written only by the worker.
-- -----------------------------------------------------------------------------
create policy "automation_rules_select_active" on public.automation_rules
  for select to authenticated
  using (public.is_active_user());

create policy "automation_rules_write_managers" on public.automation_rules
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "automation_runs_select_active" on public.automation_runs
  for select to authenticated
  using (public.is_active_user());

-- -----------------------------------------------------------------------------
-- Realtime: the UI subscribes to live changes on the inbox and orders
-- (spec 6.5 / 3). Guarded so the migration also applies on plain Postgres.
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.orders, public.conversations, public.messages;
  end if;
end;
$$;

-- ---- 20250101001100_profile_on_signup.sql ----
-- =============================================================================
-- Migration 12: Auto-create a profiles row on signup (spec section 7).
--
-- Every new auth.users row gets a public.profiles row:
--   * full_name comes from raw_user_meta_data->>'full_name' (set by the
--     signup form / admin invite).
--   * The very first user becomes 'owner'; everyone after defaults to
--     'viewer' and the owner promotes them on /settings/team.
--   * is_active defaults to true (column default).
-- =============================================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  assigned_role text;
begin
  -- First user bootstraps the workspace as owner. The trigger runs serially
  -- per insert; lock the table to avoid two concurrent first signups both
  -- seeing an empty profiles table.
  lock table public.profiles in share row exclusive mode;

  if exists (select 1 from public.profiles) then
    assigned_role := 'viewer';
  else
    assigned_role := 'owner';
  end if;

  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    assigned_role
  );

  return new;
end;
$$;

comment on function public.handle_new_user() is
  'Creates a profiles row for each new auth user. First user becomes owner, the rest default to viewer.';

create trigger trg_on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---- 20250101001200_variant_inventory_item_id.sql ----
-- =============================================================================
-- Migration 13: variants.shopify_inventory_item_id (spec 5.1 inventory_levels)
--
-- Shopify's `inventory_levels/update` webhook identifies stock by
-- `inventory_item_id` + `location_id`, not by variant id. Products/variants
-- webhooks (and the Step 5C backfill) populate this column so the worker can
-- map an inventory_levels/update event to the right `inventory_levels` row.
-- =============================================================================

alter table public.variants
  add column shopify_inventory_item_id text;

create unique index variants_shopify_inventory_item_id_idx
  on public.variants (shopify_inventory_item_id)
  where shopify_inventory_item_id is not null;

-- ---- 20250101001300_locations_shopify_location_id.sql ----
-- =============================================================================
-- Migration 14: unique index on locations.shopify_location_id (spec 5C)
--
-- The Step 5C backfill upserts `locations` rows by `shopify_location_id` so
-- `inventory_levels/update` webhooks (and the inventory backfill/reconcile)
-- can map Shopify's `location_id` to our `locations.id`.
-- =============================================================================

create unique index locations_shopify_location_id_idx
  on public.locations (shopify_location_id)
  where shopify_location_id is not null;

-- ---- 20250101001400_inventory_adjust_function.sql ----
-- =============================================================================
-- Migration 15: adjust_inventory_level() RPC (spec 6.4 / 13.7)
--
-- Atomically applies a stock adjustment (available += delta) and records the
-- inventory_movements audit row in one statement, avoiding the read-then-
-- write race the table comment warns about. owner/manager only (mirrors the
-- inventory.adjust capability and inventory_levels/inventory_movements RLS).
-- =============================================================================

create or replace function public.adjust_inventory_level(
  p_variant_id uuid,
  p_location_id uuid,
  p_delta int,
  p_reason text,
  p_reference_type text default 'manual',
  p_reference_id uuid default null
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
    (variant_id, location_id, delta, reason, reference_type, reference_id, user_id)
  values
    (p_variant_id, p_location_id, p_delta, p_reason, p_reference_type, p_reference_id, auth.uid());

  return v_level;
end;
$$;

comment on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) is
  'Atomically adjusts inventory_levels.available by delta and records the inventory_movements audit row (spec 6.4). owner/manager only.';

grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) to authenticated;

-- ---- 20250101001500_order_number_sequence.sql ----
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

-- ---- 20250101001600_conversations_whatsapp_window.sql ----
-- =============================================================================
-- Migration 17: WhatsApp 24h customer-service window (spec 5.3 / 6.5)
-- =============================================================================

alter table public.conversations
  add column last_inbound_at timestamptz;

comment on column public.conversations.last_inbound_at is
  'Timestamp of the most recent inbound customer message. Free-form WhatsApp '
  'replies are only allowed within 24h of this timestamp (spec 5.3); after '
  'that the composer must fall back to an approved template.';

-- ---- 20250101001700_whatsapp_media_bucket.sql ----
-- =============================================================================
-- Migration 18: Storage bucket for inbound WhatsApp media (spec 13.3)
-- =============================================================================

-- Meta media URLs expire in ~5 minutes — the worker downloads inbound media
-- immediately on webhook receipt and re-hosts it here. Private bucket: access
-- is via short-lived signed URLs generated by the API for the unified inbox.
insert into storage.buckets (id, name, public)
values ('whatsapp-media', 'whatsapp-media', false)
on conflict (id) do nothing;

create policy "whatsapp_media_select_active" on storage.objects
  for select to authenticated
  using (bucket_id = 'whatsapp-media' and public.is_active_user());

-- ---- 20250101001800_canned_responses.sql ----
-- =============================================================================
-- Migration 19: Canned responses library (spec 6.5)
-- =============================================================================

create table public.canned_responses (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  language text not null default 'en' check (language in ('en', 'ur')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.canned_responses is
  'Shared Roman Urdu / English canned-response library used by the inbox composer (spec 6.5).';

create index canned_responses_language_idx on public.canned_responses (language);

create trigger trg_canned_responses_updated_at
  before update on public.canned_responses
  for each row execute function public.set_updated_at();

alter table public.canned_responses enable row level security;

create policy "canned_responses_select_active" on public.canned_responses
  for select to authenticated
  using (public.is_active_user());

create policy "canned_responses_write_ops" on public.canned_responses
  for all to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

-- ---- 20250101001900_automation_recipes.sql ----
-- =============================================================================
-- Migration 20: Automation recipes (spec 6.8) — 7 pre-built rules, seeded
-- inactive so each store can review/adjust conditions before enabling.
-- =============================================================================

insert into public.automation_rules (name, "trigger", conditions, actions, is_active)
values
  (
    'COD order confirmation request',
    'order.created',
    '{"payment_method": "cod"}',
    '[{"type": "wait", "minutes": 5}, {"type": "send_wa_template", "template": "order_confirm_request"}]',
    false
  ),
  (
    'No confirmation after 24h',
    'order.no_confirmation_24h',
    null,
    '[{"type": "notify_team", "message": "Order has had no customer confirmation for over 24 hours."}, {"type": "send_wa_template", "template": "order_confirm_reminder"}]',
    false
  ),
  (
    'Shipment booked notification',
    'shipment.booked',
    null,
    '[{"type": "send_wa_template", "template": "order_shipped"}]',
    false
  ),
  (
    'Out for delivery reminder',
    'shipment.out_for_delivery',
    null,
    '[{"type": "send_wa_template", "template": "cod_reminder"}]',
    false
  ),
  (
    'Post-delivery review request',
    'shipment.delivered',
    null,
    '[{"type": "wait", "minutes": 1440}, {"type": "trigger_manychat_flow", "flow_ns": "content20250101_review_request"}]',
    false
  ),
  (
    'Failed delivery attempt follow-up',
    'shipment.failed_attempt',
    null,
    '[{"type": "send_wa_template", "template": "delivery_failed"}, {"type": "create_task", "message": "Delivery attempt failed — follow up with customer to reschedule."}]',
    false
  ),
  (
    'Abandoned checkout reminder',
    'cart.abandoned',
    null,
    '[{"type": "wait", "minutes": 120}, {"type": "send_wa_template", "template": "abandoned_cart"}]',
    false
  );

-- ---- 20250101002000_checkouts.sql ----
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

-- ---- 20250101002100_canned_responses_seed.sql ----
-- =============================================================================
-- Migration 21: Canned-response library seed (spec 6.5, Phase 4) — a starter
-- set of English + Roman Urdu replies for the inbox composer, covering order
-- confirmation, COD, shipping and common support scenarios. Stores can edit,
-- delete or add their own from /inbox.
-- =============================================================================

insert into public.canned_responses (title, body, language)
values
  (
    'Order confirmation request',
    'Hi! Thanks for your order. Can you please confirm your delivery address and that you''d like to proceed? Reply YES to confirm.',
    'en'
  ),
  (
    'Order confirmation request (Roman Urdu)',
    'Assalam o Alaikum! Aap ka order mil gaya hai. براہ کرم confirm karen ke aap ka delivery address sahi hai aur aap order proceed karna chahte hain. Confirm karne ke liye YES likh kar bhej dein.',
    'ur'
  ),
  (
    'COD reminder',
    'Just a reminder: your order is out for delivery and the rider will collect cash on delivery (COD). Please keep the exact amount ready. Thank you!',
    'en'
  ),
  (
    'COD reminder (Roman Urdu)',
    'Yeh ek yaad dehani hai: aap ka order delivery ke liye nikal gaya hai aur rider COD (cash on delivery) collect karega. براہ کرم exact amount ready rakhen. Shukriya!',
    'ur'
  ),
  (
    'Shipping/tracking update',
    'Good news! Your order has been shipped via {{courier}} and the tracking number is {{tracking_number}}. You can track it anytime — we''ll keep you posted.',
    'en'
  ),
  (
    'Shipping/tracking update (Roman Urdu)',
    'Khushkhabri! Aap ka order {{courier}} ke zariye bhej diya gaya hai aur tracking number {{tracking_number}} hai. Aap kabhi bhi track kar sakte hain — hum aap ko update karte rahenge.',
    'ur'
  ),
  (
    'Delivery delay apology',
    'We''re sorry for the delay in delivering your order. Our courier partner is experiencing higher volumes than usual, and we''re following up to get this resolved as quickly as possible.',
    'en'
  ),
  (
    'Delivery delay apology (Roman Urdu)',
    'Hamein afsos hai ke aap ka order deliver hone mein der ho rahi hai. Courier partner ke pass is waqt zyada load hai, hum jald az jald is masle ko hal karne ki koshish kar rahe hain.',
    'ur'
  ),
  (
    'Return/refund process',
    'No worries — to process your return, please share a photo of the item along with your order number. Once approved, we''ll arrange a reverse pickup and process your refund within 5-7 business days.',
    'en'
  ),
  (
    'Return/refund process (Roman Urdu)',
    'Koi baat nahi — return process karne ke liye براہ کرم item ki tasveer aur apna order number bhej dein. Approval ke baad hum reverse pickup arrange karenge aur 5-7 working days mein refund kar denge.',
    'ur'
  ),
  (
    'Out of stock notification',
    'We''re sorry, the item you ordered is currently out of stock. We can offer a similar alternative, a replacement once restocked, or a full refund — whichever you prefer.',
    'en'
  ),
  (
    'Out of stock notification (Roman Urdu)',
    'Maafi chahte hain, jo item aap ne order kiya tha woh filhal stock mein nahi hai. Hum aap ko similar alternative, restock hone par replacement, ya phir poora refund de sakte hain — jo aap behtar samjhen.',
    'ur'
  ),
  (
    'Payment received confirmation',
    'Thank you! We''ve received your payment and your order is now confirmed. We''ll notify you once it ships.',
    'en'
  ),
  (
    'Payment received confirmation (Roman Urdu)',
    'Shukriya! Aap ki payment mil gayi hai aur aap ka order confirm ho gaya hai. Shipping ke baad hum aap ko inform kar dein ge.',
    'ur'
  ),
  (
    'Greeting / welcome',
    'Assalam o Alaikum! Welcome to our store. How can we help you today?',
    'en'
  ),
  (
    'Greeting / welcome (Roman Urdu)',
    'Assalam o Alaikum! Hamari store mein khush amdeed. Hum aap ki kis tarah madad kar sakte hain?',
    'ur'
  ),
  (
    'Order cancelled confirmation',
    'Your order has been cancelled as requested. If you change your mind, just message us and we''ll be happy to place it again.',
    'en'
  ),
  (
    'Order cancelled confirmation (Roman Urdu)',
    'Aap ki request par order cancel kar diya gaya hai. Agar aap dobara order karna chahein to hamein message karen, hum khushi se dobara order place kar denge.',
    'ur'
  );

-- ---- 20250101002200_app_settings.sql ----
-- =============================================================================
-- Migration 23: App branding settings (name, tagline, logo) — singleton row
-- =============================================================================
-- White-label settings shown in the sidebar, mobile header, login screen and
-- the browser tab title. Single-tenant CRM, so a one-row table (id = true)
-- is sufficient. Branding is non-sensitive and must render on the
-- unauthenticated login page, so SELECT is granted to anon as well; only the
-- owner may UPDATE it (through Settings → Branding).

create table if not exists public.app_settings (
  id boolean primary key default true,
  app_name text not null default 'Fabble CRM',
  app_tagline text not null default 'Ecommerce Operations Hub',
  logo_url text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint app_settings_singleton check (id)
);

-- Seed the single row.
insert into public.app_settings (id) values (true) on conflict (id) do nothing;

alter table public.app_settings enable row level security;

-- Public read (the login page is unauthenticated); owner-only writes.
create policy "app_settings_select_all" on public.app_settings
  for select to anon, authenticated
  using (true);

create policy "app_settings_update_owner" on public.app_settings
  for update to authenticated
  using (public.has_role(array['owner']))
  with check (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- Public storage bucket for the brand logo. Public so the login page can load
-- it without a session; uploads happen server-side via the service-role key.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('branding', 'branding', true)
on conflict (id) do nothing;

-- Owner may manage objects in the branding bucket. (Service-role uploads from
-- the API bypass RLS, but these keep user-session writes correct too; public
-- read is implicit for a public bucket.)
create policy "branding_owner_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'branding' and public.has_role(array['owner']));

create policy "branding_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'branding' and public.has_role(array['owner']))
  with check (bucket_id = 'branding' and public.has_role(array['owner']));

create policy "branding_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'branding' and public.has_role(array['owner']));

-- ---- 20250101002300_app_background.sql ----
-- =============================================================================
-- Migration 24: Dashboard background theme (image + fade/opacity)
-- =============================================================================
-- Extends the singleton app_settings row (see migration 23) with an optional
-- background image shown behind the dashboard content, plus an opacity
-- (0-100, "fade") control. Reuses the existing public `branding` bucket and
-- owner-only write policies — no new storage policies are needed.

alter table public.app_settings
  add column if not exists background_image_url text,
  add column if not exists background_opacity smallint not null default 12
    constraint app_settings_background_opacity_range check (background_opacity between 0 and 100);

alter table public.app_settings
  add column if not exists dashboard_logo_size_px smallint not null default 64
    constraint app_settings_dashboard_logo_size_range check (dashboard_logo_size_px between 32 and 160);

-- ---- 20250101002400_orders_soft_delete.sql ----
-- =============================================================================
-- Migration 24: Soft-delete column for orders
-- =============================================================================

-- Owner-only soft delete (app-gated via the `orders.delete` capability).
-- Hard deletes remain possible via the existing owner-only RLS policy, but
-- the UI/API path sets this instead so deleted orders stay auditable.
alter table public.orders add column deleted_at timestamptz;

create index orders_deleted_at_idx on public.orders (deleted_at);

-- ---- 20250101002500_products_variants_soft_delete.sql ----
-- =============================================================================
-- Migration 25: Soft-delete columns for products/variants (Inventory CRUD)
-- =============================================================================

-- Manually-added or discontinued catalog items are soft-deleted instead of
-- hard-deleted, mirroring the orders soft-delete pattern: hidden from the
-- Inventory list but kept for movement-history/audit purposes.
alter table public.products add column deleted_at timestamptz;
alter table public.variants add column deleted_at timestamptz;

create index products_deleted_at_idx on public.products (deleted_at);
create index variants_deleted_at_idx on public.variants (deleted_at);

-- ---- 20250101002600_shipments_customer_shipper_fields.sql ----
-- =============================================================================
-- Migration: add manual-entry customer & shipper fields to shipments
-- =============================================================================
-- Shipments are sometimes booked/recorded manually (not just via courier API),
-- so the consignee (customer) and sender (shipper) details need to be capturable
-- directly on the shipment row rather than only inferred from orders.shipping_*.

alter table public.shipments
  add column customer_address text,
  add column customer_phone text,
  add column customer_city text,
  add column shipper_name text,
  add column shipper_phone text,
  add column shipper_address text,
  add column shipper_city text;

-- ---- 20250101002700_inventory_negative_stock_guard.sql ----
-- =============================================================================
-- Migration 28: Negative-stock guard for adjust_inventory_level
--
-- Load test (docs/LoadTestReport.md, finding F3) showed that while
-- `available = available + delta` is atomic (no lost updates), nothing stops
-- `available` from going negative: 300 concurrent -1 decrements against a
-- balance of 100 settled at -200, silently overselling stock.
--
-- This re-defines the function to reject any adjustment that would drive
-- `available` below zero, failing the booking with a clear, catchable error
-- (SQLSTATE 23514 check_violation) instead of going negative. The signature,
-- role gate, and audit-movement write are unchanged.
-- =============================================================================

create or replace function public.adjust_inventory_level(
  p_variant_id uuid,
  p_location_id uuid,
  p_delta int,
  p_reason text,
  p_reference_type text default 'manual',
  p_reference_id uuid default null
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

  -- Atomic AND guarded: the row lock taken by UPDATE serializes concurrent
  -- adjustments, and the `available + p_delta >= 0` predicate refuses any
  -- decrement that would oversell. A refused update returns no row.
  update public.inventory_levels
  set available = available + p_delta
  where variant_id = p_variant_id
    and location_id = p_location_id
    and available + p_delta >= 0
  returning * into v_level;

  if not found then
    raise exception
      'insufficient_stock: adjusting by % would drive available below zero', p_delta
      using errcode = '23514';
  end if;

  insert into public.inventory_movements
    (variant_id, location_id, delta, reason, reference_type, reference_id, user_id)
  values
    (p_variant_id, p_location_id, p_delta, p_reason, p_reference_type, p_reference_id, auth.uid());

  return v_level;
end;
$$;

comment on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) is
  'Atomically adjusts inventory_levels.available by delta (rejecting any decrement that would go below 0) and records the inventory_movements audit row (spec 6.4). owner/manager only.';

grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) to authenticated;

-- ---- 20250101002800_orders_customers_trgm_search.sql ----
-- =============================================================================
-- Migration 29: Trigram indexes for ILIKE search (load test finding F4)
--
-- The orders list search builds
--   order_number ILIKE '%term%' OR shipping_name ILIKE '%term%'
--   OR shipping_phone ILIKE '%term%'
-- Leading-wildcard ILIKE cannot use a btree index, so at 100k orders the
-- planner did a full sequential scan ("Rows Removed by Filter: 100000",
-- ~55ms) that grows linearly with table size.
--
-- pg_trgm GIN indexes make `ILIKE '%term%'` index-backed. Customer name/phone
-- search benefits the same way.
-- =============================================================================

create extension if not exists pg_trgm;

-- Orders list search columns (apps/web orders/page.tsx).
create index if not exists orders_order_number_trgm
  on public.orders using gin (order_number gin_trgm_ops);
create index if not exists orders_shipping_name_trgm
  on public.orders using gin (shipping_name gin_trgm_ops);
create index if not exists orders_shipping_phone_trgm
  on public.orders using gin (shipping_phone gin_trgm_ops);

-- Customer directory search (full_name / phone) benefits identically.
create index if not exists customers_full_name_trgm
  on public.customers using gin (full_name gin_trgm_ops);
create index if not exists customers_phone_trgm
  on public.customers using gin (phone gin_trgm_ops);

-- ---- 20250101002900_upsert_customer_by_phone_rpc.sql ----
-- =============================================================================
-- Migration 30: Atomic customer-by-phone upsert RPC (load test findings F1/F2)
--
-- Identity resolution (packages/shared/src/identity.ts) does a non-atomic
-- SELECT-by-phone -> if-miss INSERT. Under a burst of concurrent first-contact
-- messages from the same phone, two transactions both miss and both insert,
-- and one fails with 23505 (reproduced in docs/LoadTestReport.md). The app's
-- catch-23505-and-reread recovery keeps it correct, but does redundant work.
--
-- This RPC removes the race at the source with a single atomic statement.
-- NOTE (finding F2): the phone uniqueness is a *partial* unique index
--   (... WHERE phone IS NOT NULL), so a plain `ON CONFLICT (phone)` raises
--   "no unique or exclusion constraint matching the ON CONFLICT specification".
--   The conflict target must repeat the predicate, as below.
--
-- The function only handles the phone path (the dominant case and the one
-- that races on the master key); the caller keeps its existing logic for
-- channel-id-only identities. It returns the id of the row that now owns the
-- phone, creating it if absent — never erroring on a concurrent insert. Field
-- merging (fill-missing) stays in the caller, applied to the returned row.
-- =============================================================================

create or replace function public.upsert_customer_by_phone(p_incoming jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_phone text := nullif(p_incoming ->> 'phone', '');
begin
  if v_phone is null then
    raise exception 'upsert_customer_by_phone: p_incoming.phone is required'
      using errcode = '22023';
  end if;

  insert into public.customers (
    phone, wa_id, shopify_customer_id, manychat_subscriber_id,
    instagram_username, facebook_psid, email, full_name, city, address, source
  )
  values (
    v_phone,
    nullif(p_incoming ->> 'wa_id', ''),
    nullif(p_incoming ->> 'shopify_customer_id', ''),
    nullif(p_incoming ->> 'manychat_subscriber_id', ''),
    nullif(p_incoming ->> 'instagram_username', ''),
    nullif(p_incoming ->> 'facebook_psid', ''),
    nullif(p_incoming ->> 'email', ''),
    nullif(p_incoming ->> 'full_name', ''),
    nullif(p_incoming ->> 'city', ''),
    nullif(p_incoming ->> 'address', ''),
    nullif(p_incoming ->> 'source', '')
  )
  on conflict (phone) where phone is not null
  do update set updated_at = now()  -- no-op touch so RETURNING yields the row
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.upsert_customer_by_phone(jsonb) is
  'Atomically returns the customer id owning p_incoming.phone, creating the row if absent. Eliminates the identity-merge 23505 race (load test F1/F2). Caller applies fill-missing merge to the returned row.';

grant execute on function public.upsert_customer_by_phone(jsonb) to authenticated, service_role;

-- ---- 20250101003000_upsert_conversation_rpc.sql ----
-- =============================================================================
-- Migration 31: Atomic inbound-conversation upsert RPC
--
-- Both `apps/worker/src/handlers/whatsapp/index.ts` (upsertWhatsAppConversation)
-- and `apps/web/src/app/api/inbound/manychat/lead/route.ts` did a non-atomic
-- SELECT-by-(channel, external_thread_id) -> if-miss INSERT else UPDATE. Under
-- concurrent first-contact deliveries on the same thread (e.g. a retried
-- webhook racing the original, or two rapid inbound messages before the first
-- transaction commits), both can miss the SELECT and then both try to INSERT,
-- and the second hits 23505 on the `(channel, external_thread_id)` unique
-- constraint — the same race shape as F1/F2 on `customers.phone`, just on the
-- conversation thread key instead of the identity key.
--
-- This RPC closes it with a single atomic INSERT ... ON CONFLICT DO UPDATE,
-- mirroring `upsert_customer_by_phone`. It always bumps `unread_count` by 1
-- (the caller no longer needs to read the existing count first) and returns
-- the conversation id.
-- =============================================================================

create or replace function public.upsert_inbound_conversation(
  p_customer_id uuid,
  p_channel text,
  p_external_thread_id text,
  p_preview text,
  p_occurred_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.conversations (
    customer_id, channel, external_thread_id, status,
    last_message_at, last_inbound_at, last_message_preview, unread_count
  )
  values (
    p_customer_id, p_channel, p_external_thread_id, 'open',
    p_occurred_at, p_occurred_at, p_preview, 1
  )
  on conflict (channel, external_thread_id) do update set
    customer_id = excluded.customer_id,
    last_message_at = excluded.last_message_at,
    last_inbound_at = excluded.last_inbound_at,
    last_message_preview = excluded.last_message_preview,
    unread_count = public.conversations.unread_count + 1,
    status = 'open'
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) is
  'Atomically finds-or-creates the conversations row for (channel, external_thread_id) and bumps inbox bookkeeping. Eliminates the conversation-upsert 23505 race on concurrent inbound deliveries.';

grant execute on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) to authenticated, service_role;

-- ---- 20250101003100_message_send_queue_columns.sql ----
-- =============================================================================
-- Migration 32: columns needed to queue outbound WhatsApp sends
--
-- The `message-send` queue (apps/worker/src/handlers/message-send) replaces
-- the inline `WhatsAppClient.sendTemplate()` call previously made by the
-- `send_wa_template` automation action. The action now writes a `pending`
-- `messages` row up front and enqueues a job referencing it; the worker
-- loads the row, calls the Graph API, then updates it to `sent`/`failed`.
-- Template sends need the template's language + body components to survive
-- that round trip, and failed sends need somewhere to record why.
-- =============================================================================

alter table public.messages
  add column template_language text,
  add column template_components jsonb,
  add column error text;

comment on column public.messages.template_language is
  'WhatsApp template language code (e.g. "en"). Set only for type=template rows sent via the message-send queue.';
comment on column public.messages.template_components is
  'WhatsApp template components array (Graph API shape) as sent. Set only for type=template rows sent via the message-send queue.';
comment on column public.messages.error is
  'Delivery failure reason, set by the message-send worker when a queued send fails. Cleared on a subsequent successful send.';

-- ---- 20250101003200_orders_source_dedupe_key.sql ----
-- =============================================================================
-- Migration 33: orders.source_dedupe_key — idempotency guard for inbound
-- order-creation webhooks that carry no provider-issued delivery id (spec 5.4).
--
-- ManyChat's "External Request" action retries on any non-2xx response or
-- timeout with no request id to dedupe on (unlike Shopify's
-- X-Shopify-Webhook-Id, guarded via webhook_events UNIQUE (provider,
-- external_id)). A retried DM-order flow must not create a second order for
-- the same checkout. The dedupe key is computed by the route from the
-- customer + item content, bucketed into a short time window, so retries of
-- the same checkout collapse onto one order while a genuinely new order from
-- the same customer later is not blocked.
-- =============================================================================

alter table public.orders
  add column source_dedupe_key text unique;

comment on column public.orders.source_dedupe_key is
  'Idempotency key for inbound order webhooks with no provider delivery id (e.g. ManyChat DM orders). NULL for Shopify/manual orders, which dedupe via shopify_order_id / staff action instead.';

-- ---- 20250101003300_shipments_loadsheet_generated_at.sql ----
-- =============================================================================
-- Migration 34: shipments.loadsheet_generated_at — tracks which shipments
-- have already been bundled into a printed courier load sheet.
--
-- The "Find shipments by date range" panel on the Load Sheets tab (Courier
-- module) queries booked-but-not-picked shipments to build a new batch.
-- Without this column, a CN that had already been put on a load sheet kept
-- reappearing in every later search over the same date range, since nothing
-- recorded that it had already been bundled. Stamped by
-- POST /api/courier/loadsheet on a successful generation; the search
-- excludes any shipment where it's already set.
-- =============================================================================

alter table public.shipments
  add column loadsheet_generated_at timestamptz;

comment on column public.shipments.loadsheet_generated_at is
  'Set when this shipment was last included in a successfully generated courier load sheet (spec 6.7). NULL means never bundled, or bundled again is intentional (not currently supported — re-bundling requires clearing this manually).';

-- ---- 20250101003400_shipments_customers_integrity_fixes.sql ----
-- =============================================================================
-- Migration 35: data-integrity/index fixes found by this session's
-- foundation audit.
--
-- 1. shipments.cn_number had no uniqueness guarantee, but
--    /api/courier/advice/route.ts queries it with `.eq("cn_number",
--    ...).maybeSingle()` (no courier scoping) -- a real duplicate would
--    throw there. A partial unique index (NULLs excluded, since a
--    shipment can be created before a CN is assigned) enforces what the
--    application code already assumes. If this fails to apply because
--    real duplicate cn_number rows already exist, that is itself a real
--    data-quality issue to investigate before retrying -- do not relax
--    this to work around it.
-- 2. shipments.status had no CHECK constraint, unlike every other status
--    column in the schema (orders.status, customers.cod_risk_score,
--    conversations.status, ...), despite backing a partial index
--    (shipments_cod_pending_idx) and exact-match automation logic.
-- 3. customers.city is searched via leading-wildcard ILIKE (the customers
--    list `q` filter) but only had a plain btree index -- its siblings
--    (full_name, phone) already got GIN trigram indexes in migration 29
--    specifically to make that scan pattern index-backed; city was missed.
-- 4. The Load Sheets "pending pickup" query
--    (courier + status='booked' + loadsheet_generated_at IS NULL +
--    created_at range, see /api/courier/pending-pickup/route.ts) had no
--    supporting index even though loadsheet_generated_at was added in the
--    previous migration specifically for this query.
-- 5. customers.cod_risk_score is filtered by the customers list `risk`
--    query param with no index at all.
-- =============================================================================

-- 1. cn_number uniqueness (partial: a shipment may exist briefly before a
-- CN is assigned, and NULLs are excluded rather than relying on Postgres's
-- default "multiple NULLs are distinct" behavior, so the intent is explicit).
create unique index if not exists shipments_cn_number_unique_idx
  on public.shipments (cn_number)
  where cn_number is not null;

-- 2. shipments.status CHECK constraint, mirroring SHIPMENT_STATUSES in
-- packages/shared/src/shipments.ts exactly. NULL remains allowed (CHECK
-- constraints don't apply to NULL) for a shipment row before its first
-- status is set.
alter table public.shipments
  add constraint shipments_status_check
  check (status is null or status in (
    'booked', 'picked', 'in_transit', 'out_for_delivery', 'delivered',
    'failed_attempt', 'return_initiated', 'returned', 'lost', 'cancelled'
  ));

-- 3. customers.city trigram index, matching the pattern already applied to
-- full_name/phone in migration 29.
create index if not exists customers_city_trgm
  on public.customers using gin (city gin_trgm_ops);

-- 4. Composite partial index for the load-sheet "pending pickup" query --
-- partial on loadsheet_generated_at IS NULL since that's the query's most
-- selective filter (once a shipment is bundled, it's excluded from every
-- future search over any date range).
create index if not exists shipments_pending_pickup_idx
  on public.shipments (courier, status, created_at)
  where loadsheet_generated_at is null;

-- 5. customers.cod_risk_score index for the customers list `risk` filter.
create index if not exists customers_cod_risk_score_idx
  on public.customers (cod_risk_score);

-- ---- 20260726014726_customer_fk_on_delete.sql ----
-- =============================================================================
-- Migration 36: explicit ON DELETE behavior for every FK referencing
-- customers.id.
--
-- orders.customer_id, conversations.customer_id and checkouts.customer_id
-- were all declared as a plain `references public.customers (id)` with no
-- ON DELETE clause, which defaults to ON DELETE NO ACTION. Nothing in the
-- app currently deletes a customers row, so this has never fired, but it
-- is a landmine for the first feature that does (an admin "delete
-- customer" action, or a GDPR/PIPEDA-style erasure request): the delete
-- would fail with a raw foreign-key-violation error the instant that
-- customer has ever placed an order, started a conversation, or abandoned
-- a checkout -- i.e. almost always, since those are exactly the customers
-- worth deleting.
--
-- The fix is ON DELETE SET NULL, not CASCADE: orders are financial/
-- operational records (COD reconciliation, inventory history, courier
-- CNs) and conversations/checkouts are support/attribution history --
-- none of them should ever be silently destroyed by deleting the person
-- they're associated with. Setting customer_id to NULL detaches the PII
-- link while preserving the record itself, which is also the behavior a
-- real erasure request needs (delete the person's identifying data, keep
-- the anonymized transaction for accounting/legal retention). All three
-- columns are already nullable, so SET NULL is valid without a data
-- migration.
--
-- Postgres names an inline, unnamed FK constraint `<table>_<column>_fkey`
-- by default -- the names below are exactly what these three `CREATE
-- TABLE` statements produced.
-- =============================================================================

alter table public.orders
  drop constraint orders_customer_id_fkey,
  add constraint orders_customer_id_fkey
    foreign key (customer_id) references public.customers (id) on delete set null;

alter table public.conversations
  drop constraint conversations_customer_id_fkey,
  add constraint conversations_customer_id_fkey
    foreign key (customer_id) references public.customers (id) on delete set null;

alter table public.checkouts
  drop constraint checkouts_customer_id_fkey,
  add constraint checkouts_customer_id_fkey
    foreign key (customer_id) references public.customers (id) on delete set null;

-- ---- 20260726060000_atomic_committed_inventory.sql ----
-- =============================================================================
-- Migration 37: atomic adjustment of inventory_levels.committed
--
-- Migration 28 made `available` safe against concurrent adjustment by
-- rewriting adjust_inventory_level() as a single guarded UPDATE. It did
-- nothing for `committed`, and nothing else ever did either: every writer of
-- that column in the codebase does a JS-side read-modify-write —
--
--   apps/web/src/lib/inventory.ts                    (order confirm/cancel/edit)
--   apps/web/src/app/api/orders/bulk/status/route.ts (a second copy)
--   apps/worker/src/handlers/courier-tracking-poll.ts(return release, batched)
--   apps/worker/src/handlers/leopards/index.ts       (via the poll helper)
--
-- — i.e. SELECT committed, then UPDATE committed = f(value read). Two
-- concurrent confirms for the same variant both read committed=5 and both
-- write 6: one hold is silently lost, and the order it belonged to is now
-- overselling. The `Math.max(0, ...)` at each call site reads like a floor
-- guard but is applied to an already-stale value, so it clamps the wrong
-- number rather than preventing the lost update.
--
-- This adds the missing counterpart to adjust_inventory_level(): a single
-- UPDATE that reads and writes `committed` inside one statement, so the row
-- lock Postgres takes for the UPDATE serializes concurrent callers and
-- `greatest(0, ...)` is evaluated against the post-lock tuple.
--
-- Deliberately NOT gated on has_role(): unlike adjust_inventory_level (which
-- is invoked with the caller's own client from /api/inventory/adjust and
-- therefore has a real auth.uid()), this function is called from the worker,
-- where there is no authenticated user at all. It is instead made
-- unreachable from any client by revoking EXECUTE from anon/authenticated —
-- only service-role, server-side code can call it, and every call site is
-- already behind its own authorization check.
--
-- Also adds the CHECK constraint `committed` never had. Any pre-existing
-- negative value would block this migration; that is intentional (it would
-- be evidence of the very lost-update bug this fixes, and should be
-- inspected rather than silently clamped).
-- =============================================================================

create or replace function public.adjust_committed_inventory(
  p_variant_id uuid,
  p_location_id uuid,
  p_delta int
)
returns public.inventory_levels
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level public.inventory_levels;
begin
  -- Ensure the row exists so the UPDATE below always has a target. Seeded at
  -- committed = 0, never at p_delta -- the UPDATE applies the delta exactly
  -- once, whether or not this insert created the row.
  insert into public.inventory_levels (variant_id, location_id, available, committed)
  values (p_variant_id, p_location_id, 0, 0)
  on conflict (variant_id, location_id) do nothing;

  -- Atomic: `committed + p_delta` is evaluated against the locked tuple, not
  -- against a value read in an earlier round trip. greatest(0, ...) floors a
  -- release that would otherwise go negative (e.g. a return processed twice
  -- by both the Leopards push and the tracking poll) without failing the
  -- caller -- releasing more than was held is a no-op, not an error.
  update public.inventory_levels
  set committed = greatest(0, committed + p_delta)
  where variant_id = p_variant_id
    and location_id = p_location_id
  returning * into v_level;

  return v_level;
end;
$$;

comment on function public.adjust_committed_inventory(uuid, uuid, int) is
  'Atomically adjusts inventory_levels.committed by delta, flooring at 0. The committed-column counterpart to adjust_inventory_level(). Service-role only: called server-side (API routes + worker) as a side effect of an already-authorized order/shipment transition, so it carries no has_role gate and is not reachable from a client.';

revoke execute on function public.adjust_committed_inventory(uuid, uuid, int) from public;
revoke execute on function public.adjust_committed_inventory(uuid, uuid, int) from anon;
revoke execute on function public.adjust_committed_inventory(uuid, uuid, int) from authenticated;
grant execute on function public.adjust_committed_inventory(uuid, uuid, int) to service_role;

alter table public.inventory_levels
  add constraint inventory_levels_committed_non_negative
  check (committed >= 0);

-- ---- 20260726060100_automation_runs_claim.sql ----
-- =============================================================================
-- Migration 38: make automation_runs a claim record, not just a log
--
-- apps/worker/src/handlers/automations/index.ts guards against re-running a
-- rule by SELECTing automation_runs for (entity_id, rule_id) and skipping any
-- rule that already has a row. That is a read-then-act TOCTOU with nothing
-- behind it: `automation_runs` has only two non-unique indexes, so two
-- concurrent deliveries of the same trigger (a duplicate enqueue, or two
-- workers picking up a stalled job) both read an empty set, both execute the
-- rule's actions, and both insert a run row afterwards. For a rule whose
-- first action is `send_wa_template`, that is a duplicate WhatsApp message
-- delivered to a real customer.
--
-- This converts the row from an after-the-fact log entry into a claim taken
-- BEFORE the actions run, enforced by the database:
--
--   1. A partial unique index on (rule_id, entity_id) so a second concurrent
--      claim raises 23505 instead of silently succeeding. Partial because
--      both columns are nullable, and Postgres treats NULLs as distinct --
--      being explicit here documents that only fully-populated pairs are
--      constrained.
--   2. 'running' added to the status CHECK, so a claim can be recorded
--      before the outcome is known and updated in place afterwards.
--
-- Pre-existing duplicate pairs would block the index, so they are collapsed
-- to the most recent row first. Any such duplicate is itself evidence of the
-- race this migration closes.
--
-- Note this makes the table no longer strictly append-only (a claim row is
-- updated once, from 'running' to its terminal status); the original table
-- comment said otherwise and is corrected below.
-- =============================================================================

-- 1. Collapse any existing duplicate (rule_id, entity_id) pairs, keeping the
-- most recent row. Ties on created_at are broken by id so the delete is
-- deterministic.
delete from public.automation_runs a
using public.automation_runs b
where a.rule_id = b.rule_id
  and a.entity_id = b.entity_id
  and a.rule_id is not null
  and a.entity_id is not null
  and (a.created_at < b.created_at
       or (a.created_at = b.created_at and a.id < b.id));

-- 2. Allow the intermediate 'running' state.
alter table public.automation_runs
  drop constraint automation_runs_status_check;

alter table public.automation_runs
  add constraint automation_runs_status_check
  check (status in ('running', 'success', 'failed', 'skipped'));

-- 3. The claim constraint itself.
create unique index automation_runs_rule_entity_uniq
  on public.automation_runs (rule_id, entity_id)
  where rule_id is not null and entity_id is not null;

comment on table public.automation_runs is
  'One row per (rule, entity) execution, rendered in the rule run-log UI (spec 6.8). The row is INSERTed as a claim with status=running before the actions execute -- the unique index on (rule_id, entity_id) is what makes concurrent delivery of the same trigger idempotent -- then updated in place to its terminal status.';
