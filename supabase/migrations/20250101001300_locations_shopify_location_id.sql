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
