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
