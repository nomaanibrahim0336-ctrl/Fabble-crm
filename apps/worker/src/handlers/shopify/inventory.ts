import type { SupabaseClient } from "@supabase/supabase-js";

import { log, toIdString, type ShopifyInventoryLevelPayload } from "./util";

/**
 * Handler for `inventory_levels/update`. Shopify identifies stock by
 * `inventory_item_id` + `location_id`, neither of which are our primary
 * keys — both must be resolved to our `variants`/`locations` rows via the
 * `shopify_*` mapping columns. If either side is unresolvable (e.g. the
 * product/location hasn't been synced yet), log and skip rather than
 * failing the job — a later products/locations sync will backfill the
 * mapping and a subsequent webhook will correct the stock level.
 */
export async function applyInventoryLevelFromShopify(
  level: ShopifyInventoryLevelPayload,
  supabase: SupabaseClient,
): Promise<void> {
  const inventoryItemId = toIdString(level.inventory_item_id);
  const locationId = toIdString(level.location_id);
  if (!inventoryItemId || !locationId) {
    throw new Error("Shopify inventory_levels payload missing inventory_item_id/location_id");
  }

  const { data: variant, error: variantError } = await supabase
    .from("variants")
    .select("id")
    .eq("shopify_inventory_item_id", inventoryItemId)
    .maybeSingle<{ id: string }>();
  if (variantError) {
    throw new Error(`variant lookup failed: ${variantError.message}`);
  }
  if (!variant) {
    log("warn", "inventory_levels/update: no variant for inventory_item_id, skipping", {
      inventoryItemId,
      locationId,
    });
    return;
  }

  const { data: location, error: locationError } = await supabase
    .from("locations")
    .select("id")
    .eq("shopify_location_id", locationId)
    .maybeSingle<{ id: string }>();
  if (locationError) {
    throw new Error(`location lookup failed: ${locationError.message}`);
  }
  if (!location) {
    log("warn", "inventory_levels/update: no location for location_id, skipping", {
      inventoryItemId,
      locationId,
    });
    return;
  }

  const available = level.available ?? 0;
  const { error: upsertError } = await supabase.from("inventory_levels").upsert(
    {
      variant_id: variant.id,
      location_id: location.id,
      available,
    },
    { onConflict: "variant_id,location_id" },
  );
  if (upsertError) {
    throw new Error(`upsert inventory_levels failed: ${upsertError.message}`);
  }

  log("info", "inventory level synced", {
    variantId: variant.id,
    locationId: location.id,
    available,
  });
}
