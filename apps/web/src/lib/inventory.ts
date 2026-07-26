import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Applies a signed quantity delta to each variant's committed inventory at
 * the default location — positive deltas commit additional stock (order
 * confirmed, or items added during an edit), negative deltas release it
 * (order cancelled/deleted, or items removed/reduced during an edit).
 * `committed` never drops below 0. Pass the service-role client — the
 * `adjust_committed_inventory` RPC is granted to service_role only.
 *
 * Each delta goes through that RPC rather than a select-then-update pair.
 * The previous version read `committed`, then wrote
 * `Math.max(0, value + delta)` on a separate round trip: two concurrent
 * confirms for the same variant both read 5 and both wrote 6, silently
 * losing one hold and overselling the stock. `Math.max` looked like a floor
 * guard but was computed from an already-stale read, so it clamped the wrong
 * number instead of preventing the lost update. The RPC does the read and
 * the write inside one statement, so Postgres' row lock serializes
 * concurrent callers.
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

  // Sum per variant first: a variant appearing twice on one order (or across
  // the batch) then costs one atomic call instead of several, and the
  // intermediate values never become visible to a concurrent reader.
  const byVariant = new Map<string, number>();
  for (const { variantId, delta } of nonZero) {
    byVariant.set(variantId, (byVariant.get(variantId) ?? 0) + delta);
  }

  for (const [variantId, delta] of byVariant) {
    if (delta === 0) continue;
    const { error } = await admin.rpc("adjust_committed_inventory", {
      p_variant_id: variantId,
      p_location_id: defaultLocation.id,
      p_delta: delta,
    });
    if (error) return { error: error.message };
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
