import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Applies a signed quantity delta to each variant's committed inventory at
 * the default location — positive deltas commit additional stock (order
 * confirmed, or items added during an edit), negative deltas release it
 * (order cancelled/deleted, or items removed/reduced during an edit).
 * `committed` never drops below 0. Pass the service-role client — RLS
 * restricts `inventory_levels` writes to owner/manager.
 */
export async function adjustCommittedInventory(
  admin: SupabaseClient,
  deltas: { variantId: string; delta: number }[],
): Promise<{ error: string | null }> {
  const nonZero = deltas.filter((d) => d.delta !== 0);
  if (nonZero.length === 0) return { error: null };

  const { data: defaultLocation, error: locationError } = await admin
    .from("locations")
    .select("id")
    .eq("is_default", true)
    .maybeSingle<{ id: string }>();
  if (locationError) return { error: locationError.message };
  if (!defaultLocation) return { error: null };

  for (const { variantId, delta } of nonZero) {
    const { data: level, error: levelError } = await admin
      .from("inventory_levels")
      .select("id, committed")
      .eq("variant_id", variantId)
      .eq("location_id", defaultLocation.id)
      .maybeSingle<{ id: string; committed: number }>();
    if (levelError) return { error: levelError.message };

    if (level) {
      const { error } = await admin
        .from("inventory_levels")
        .update({ committed: Math.max(0, level.committed + delta) })
        .eq("id", level.id);
      if (error) return { error: error.message };
    } else if (delta > 0) {
      const { error } = await admin.from("inventory_levels").insert({
        variant_id: variantId,
        location_id: defaultLocation.id,
        available: 0,
        committed: delta,
      });
      if (error) return { error: error.message };
    }
  }
  return { error: null };
}

/**
 * Releases the committed-inventory hold for every item on an order once its
 * shipment is confirmed returned by the courier. Nothing else in the
 * codebase ever releases the hold placed at confirm-time except cancelling
 * (`adjustCommittedInventory` via the cancel/delete routes) — a `returning
 * -> returned` transition previously left the hold in place forever, even
 * though the physical stock is back in hand. Pass the service-role client —
 * RLS restricts `inventory_levels` writes to owner/manager.
 */
export async function releaseInventoryOnReturn(admin: SupabaseClient, orderId: string): Promise<{ error: string | null }> {
  const { data: items, error: itemsError } = await admin
    .from("order_items")
    .select("variant_id, quantity")
    .eq("order_id", orderId);
  if (itemsError) return { error: itemsError.message };

  return adjustCommittedInventory(
    admin,
    (items ?? [])
      .filter((item) => item.variant_id)
      .map((item) => ({ variantId: item.variant_id as string, delta: -item.quantity })),
  );
}
