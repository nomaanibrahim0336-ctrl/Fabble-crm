import type { SupabaseClient } from "@supabase/supabase-js";
import { log, PURGE_DELETED_ORDERS_RETENTION_DAYS } from "@fabble/shared";

/** Matches the other scheduled scans' batch cap (no-confirmation, cart-abandoned, fulfillment sweep). */
const PURGE_BATCH_LIMIT = 500;

/**
 * Permanently deletes `orders` rows soft-deleted more than
 * {@link PURGE_DELETED_ORDERS_RETENTION_DAYS} days ago.
 *
 * `shipments.order_id` has no cascade on `orders` (deliberate, so a booking
 * survives independently of its order) — so a shipment row referencing an
 * order blocks that order's own delete until it's removed first. Everything
 * else that references `orders.id` (`order_items`, `order_timeline`,
 * `order_fulfillment_state`/`_events`, `failed_delivery_costs`) cascades
 * automatically once the order row goes.
 *
 * The 7-day (retention constant) window and the restore path on
 * /orders/deleted are the recovery mechanism — once this runs, the order and
 * its shipment/COD history are gone for good.
 */
export async function runPurgeDeletedOrders(supabase: SupabaseClient): Promise<void> {
  const cutoff = new Date(Date.now() - PURGE_DELETED_ORDERS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const { data: candidates, error: loadError } = await supabase
    .from("orders")
    .select("id")
    .not("deleted_at", "is", null)
    .lt("deleted_at", cutoff)
    .limit(PURGE_BATCH_LIMIT)
    .returns<{ id: string }[]>();
  if (loadError) {
    throw new Error(`load orders eligible for purge failed: ${loadError.message}`);
  }
  if (!candidates || candidates.length === 0) {
    log("info", "worker.purge-deleted-orders", "purge complete", { purged: 0 });
    return;
  }

  const orderIds = candidates.map((row) => row.id);

  const { error: shipmentsError } = await supabase.from("shipments").delete().in("order_id", orderIds);
  if (shipmentsError) {
    throw new Error(`delete shipments for purge failed: ${shipmentsError.message}`);
  }

  const { error: ordersError } = await supabase.from("orders").delete().in("id", orderIds);
  if (ordersError) {
    throw new Error(`delete orders for purge failed: ${ordersError.message}`);
  }

  log("info", "worker.purge-deleted-orders", "purge complete", { purged: orderIds.length });
}
