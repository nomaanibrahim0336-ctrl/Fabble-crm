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
