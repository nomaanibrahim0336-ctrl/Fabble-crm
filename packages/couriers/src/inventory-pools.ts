import type { SupabaseClient } from "@supabase/supabase-js";
import { log, type InventoryPoolAction, type OrderStatus } from "@fabble/shared";

/**
 * Live Inventory (spec: 3-pool tracking — Warehouse/Courier/Return) —
 * automatic pool movement triggered by an order's courier-driven status
 * transition. Shared by every reconcile/webhook path in this package plus
 * the worker's direct webhook handlers, so "delivered"/"returning" always
 * move stock the same way regardless of which code path observed it first
 * (push webhook, portal reconcile, or the tracking-poll fallback).
 *
 * `handover` (Warehouse → Courier) is deliberately NOT triggered here — it
 * fires once, synchronously, from `POST /api/orders/:id/book-courier` at the
 * moment staff hand the packed order to the rider (see apps/web's
 * book-courier route), which is a cleaner, single-call-site signal than any
 * courier status webhook.
 *
 * `return_restock` (Return → Warehouse) is intentionally manual-only (spec
 * section 2.1, action 4: requires a human quality check before restocking),
 * exposed as a Live Inventory quick action rather than any automatic hook.
 */
const ORDER_STATUS_TO_POOL_ACTION: Partial<Record<OrderStatus, InventoryPoolAction>> = {
  delivered: "delivery",
  returning: "return_initiate",
};

interface OrderItemRow {
  variant_id: string | null;
  quantity: number;
}

/**
 * Applies the pool action implied by `targetOrderStatus` (if any) to every
 * line item on `orderId`, using the default location. Best-effort per
 * variant: insufficient stock or a missing default location is logged and
 * skipped rather than thrown, so one bad line item never blocks the rest of
 * a webhook/reconcile batch from completing.
 */
export async function applyPoolActionForOrderTransition(
  admin: SupabaseClient,
  orderId: string,
  targetOrderStatus: OrderStatus,
): Promise<void> {
  const action = ORDER_STATUS_TO_POOL_ACTION[targetOrderStatus];
  if (!action) return;

  // Best-effort end to end: this runs as a side effect of a courier status
  // transition that has already been committed, so a failure here (missing
  // default location, a transient query error, etc.) must never bubble up
  // and abort the caller's own order/timeline updates.
  try {
    const [{ data: order }, { data: items }, { data: defaultLocation }] = await Promise.all([
      admin.from("orders").select("order_number").eq("id", orderId).maybeSingle<{ order_number: string | null }>(),
      admin.from("order_items").select("variant_id, quantity").eq("order_id", orderId).returns<OrderItemRow[]>(),
      admin.from("locations").select("id").eq("is_default", true).maybeSingle<{ id: string }>(),
    ]);

    if (!defaultLocation) {
      log("warn", "couriers.inventory-pools", "no default location configured, skipping pool action", {
        orderId,
        action,
      });
      return;
    }

    const quantityByVariant = new Map<string, number>();
    for (const item of items ?? []) {
      if (!item.variant_id) continue;
      quantityByVariant.set(item.variant_id, (quantityByVariant.get(item.variant_id) ?? 0) + item.quantity);
    }
    if (quantityByVariant.size === 0) return;

    const referenceLabel = `Order #${order?.order_number ?? orderId.slice(0, 8)}`;

    for (const [variantId, quantity] of quantityByVariant) {
      if (quantity <= 0) continue;
      const { error } = await admin.rpc("apply_inventory_pool_action", {
        p_variant_id: variantId,
        p_location_id: defaultLocation.id,
        p_action: action,
        p_quantity: quantity,
        p_reference_type: "order",
        p_reference_id: orderId,
        p_reference_label: referenceLabel,
        p_user_id: null,
        p_notes: `Automatic — order transitioned to '${targetOrderStatus}'.`,
      });
      if (error) {
        log("warn", "couriers.inventory-pools", "failed to apply automatic pool action", {
          orderId,
          variantId,
          action,
          error: error.message,
        });
      }
    }
  } catch (err) {
    log("warn", "couriers.inventory-pools", "unexpected error applying automatic pool action", {
      orderId,
      action,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
