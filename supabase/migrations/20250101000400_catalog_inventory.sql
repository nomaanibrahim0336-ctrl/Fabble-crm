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
