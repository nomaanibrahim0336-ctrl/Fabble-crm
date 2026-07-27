-- ============================================================================
-- Make Shopify location upserts compatible with PostgREST ON CONFLICT.
--
-- The original partial unique index only enforces uniqueness for non-null
-- IDs, but Postgres cannot infer a partial unique index from
-- `ON CONFLICT (shopify_location_id)` unless the same predicate is supplied.
-- Supabase-js/PostgREST's `upsert(..., { onConflict: "shopify_location_id" })`
-- does not send that predicate, causing Shopify backfill/sync to fail with:
-- "there is no unique or exclusion constraint matching the ON CONFLICT
-- specification".
--
-- A regular UNIQUE constraint has the desired semantics: PostgreSQL treats
-- NULLs as distinct by default, so multiple manually-created locations
-- without a Shopify mapping remain allowed while mapped IDs stay unique.
-- ============================================================================

drop index if exists public.locations_shopify_location_id_idx;

alter table public.locations
  add constraint locations_shopify_location_id_key unique (shopify_location_id);
