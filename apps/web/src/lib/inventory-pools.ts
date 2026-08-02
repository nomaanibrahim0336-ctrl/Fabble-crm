import type { SupabaseClient } from "@supabase/supabase-js";
import { log } from "@fabble/shared";

/**
 * Live Inventory (spec: 3-pool tracking — Warehouse/Courier/Return).
 *
 * `handover` (Warehouse → Courier) fires once, synchronously, right after a
 * courier shipment is successfully booked — see
 * `POST /api/orders/:id/book-courier` — rather than from any courier status
 * webhook, since booking is the moment staff actually hand the packed order
 * to the rider. `delivery` and `return_initiate` are triggered automatically
 * from courier status transitions instead (see `@fabble/couriers`'
 * `applyPoolActionForOrderTransition`, shared with the worker). `return_restock`
 * is manual-only (requires a human quality check) and is exposed as a Live
 * Inventory quick action.
 */

interface OrderItemRow {
  variant_id: string | null;
  quantity: number;
}

/**
 * Moves every line item on `orderId` from Warehouse to Courier at the
 * default location. Best-effort per variant — insufficient warehouse stock
 * on one line item is logged and skipped rather than thrown, so it never
 * blocks the courier booking that already succeeded.
 */
export async function applyHandoverForOrder(admin: SupabaseClient, orderId: string, orderNumber: string | null): Promise<void> {
  // Best-effort: this runs after the courier booking + shipment insert have
  // already succeeded, so a failure here must never surface to the caller —
  // `book-courier`'s response should reflect the (already real) booking, not
  // this side-channel Live Inventory update.
  try {
    const [{ data: items }, { data: defaultLocation }] = await Promise.all([
      admin.from("order_items").select("variant_id, quantity").eq("order_id", orderId).returns<OrderItemRow[]>(),
      admin.from("locations").select("id").eq("is_default", true).maybeSingle<{ id: string }>(),
    ]);

    if (!defaultLocation) {
      log("warn", "web.inventory-pools", "no default location configured, skipping handover", { orderId });
      return;
    }

    const quantityByVariant = new Map<string, number>();
    for (const item of items ?? []) {
      if (!item.variant_id) continue;
      quantityByVariant.set(item.variant_id, (quantityByVariant.get(item.variant_id) ?? 0) + item.quantity);
    }
    if (quantityByVariant.size === 0) return;

    const referenceLabel = `Order #${orderNumber ?? orderId.slice(0, 8)}`;

    for (const [variantId, quantity] of quantityByVariant) {
      if (quantity <= 0) continue;
      const { error } = await admin.rpc("apply_inventory_pool_action", {
        p_variant_id: variantId,
        p_location_id: defaultLocation.id,
        p_action: "handover",
        p_quantity: quantity,
        p_reference_type: "order",
        p_reference_id: orderId,
        p_reference_label: referenceLabel,
        p_user_id: null,
        p_notes: "Automatic — courier booked.",
      });
      if (error) {
        log("warn", "web.inventory-pools", "failed to apply automatic handover", {
          orderId,
          variantId,
          error: error.message,
        });
      }
    }
  } catch (err) {
    log("warn", "web.inventory-pools", "unexpected error applying automatic handover", {
      orderId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
