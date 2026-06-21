-- =============================================================================
-- Migration 24: Soft-delete column for orders
-- =============================================================================

-- Owner-only soft delete (app-gated via the `orders.delete` capability).
-- Hard deletes remain possible via the existing owner-only RLS policy, but
-- the UI/API path sets this instead so deleted orders stay auditable.
alter table public.orders add column deleted_at timestamptz;

create index orders_deleted_at_idx on public.orders (deleted_at);
