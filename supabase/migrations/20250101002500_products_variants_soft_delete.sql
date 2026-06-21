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
