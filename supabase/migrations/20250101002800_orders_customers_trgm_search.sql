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
