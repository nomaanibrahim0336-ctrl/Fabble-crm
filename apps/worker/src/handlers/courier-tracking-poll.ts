import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnectedLeopardsClient, getConnectedPostExClient, reconcilePostExPortalShipments, type LeopardsClient } from "@fabble/couriers";
import { canTransitionOrderStatus, INVENTORY_COMMITTED_STATUSES, log, type OrderStatus, type ShipmentStatus } from "@fabble/shared";

/**
 * Real implementation of the previously-stubbed `courier-tracking-poll`
 * queue (spec 5.5's active-polling fallback for missed courier webhooks).
 * Now covers both Leopards and PostEx: each has a bulk last-status-by-date-
 * range endpoint (`LeopardsClient.getLastStatusByDateRange` /
 * `PostExClient.listOrders`), reachable here via `@fabble/couriers` now
 * that the courier client classes live in a package both apps/web and
 * apps/worker can import, instead of only inside apps/web. Previously this
 * poller duplicated a minimal hand-rolled Leopards HTTP call rather than
 * pull in the full client, and PostEx had no worker-side poller at all --
 * its shipments relied solely on the manual "Sync now" button.
 */

/** Shipment statuses that map onto an order status of the same name (mirrors apps/web's shipments/sync/route.ts). */
const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
  cancelled: "cancelled",
};

/** The subset of each courier's bulk-status entry this poller needs, keyed by tracking number. */
interface LatestStatus {
  status: ShipmentStatus;
  statusRaw: string;
  deliveryDate: string | null;
}

/**
 * Releases the committed-inventory hold for every item across a batch of
 * returned orders (mirrors apps/web's lib/inventory.ts
 * releaseInventoryOnReturn, but batched).
 *
 * Takes a list of orders rather than one at a time: the per-order version
 * re-queried the default location on every call and issued a
 * select-then-update per line item, so a poll cycle that returned several
 * orders spent most of its round trips re-reading the same rows. Here the
 * location is read once, all items are loaded in one query, and the
 * required decrement is summed per variant before writing — so a variant
 * appearing on several orders (or twice on one) costs a single update
 * instead of one per occurrence.
 */
export async function releaseInventoryForReturnedOrders(admin: SupabaseClient, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;

  const { data: defaultLocation } = await admin.from("locations").select("id").eq("is_default", true).maybeSingle<{ id: string }>();
  if (!defaultLocation) return;

  const { data: items } = await admin
    .from("order_items")
    .select("variant_id, quantity")
    .in("order_id", orderIds);

  const decrementByVariant = new Map<string, number>();
  for (const item of items ?? []) {
    if (!item.variant_id) continue;
    decrementByVariant.set(item.variant_id, (decrementByVariant.get(item.variant_id) ?? 0) + item.quantity);
  }
  if (decrementByVariant.size === 0) return;

  // One atomic RPC per variant. This previously read `committed` for every
  // affected level and then wrote `Math.max(0, committed - decrement)` on a
  // separate round trip -- a lost-update window that raced both the web
  // app's confirm/cancel paths and the Leopards push handler, which calls
  // this same function. A return processed twice (push + poll) would then
  // over-release the hold. The RPC reads and writes inside one statement and
  // floors at 0 server-side.
  for (const [variantId, decrement] of decrementByVariant) {
    if (decrement === 0) continue;
    const { error } = await admin.rpc("adjust_committed_inventory", {
      p_variant_id: variantId,
      p_location_id: defaultLocation.id,
      p_delta: -decrement,
    });
    if (error) {
      log("error", "worker.courier-tracking-poll", "failed to release committed inventory", {
        variantId,
        decrement,
        error: error.message,
      });
    }
  }
}

/**
 * Polls one courier for every non-terminal shipment's latest status and
 * applies the same reconciliation apps/web's manual "Sync now" does, so a
 * missed/failed webhook eventually self-heals instead of leaving a
 * shipment silently stuck reporting a stale status forever. Shared between
 * Leopards and PostEx — only the bulk-status fetch itself differs.
 */
async function pollCourier(
  supabase: SupabaseClient,
  courier: "leopards" | "postex",
  latestByCn: Map<string, LatestStatus>,
): Promise<{ scanned: number; changed: number; updated: number }> {
  const { data: shipments, error } = await supabase
    .from("shipments")
    .select("id, order_id, cn_number, status")
    .eq("courier", courier)
    .not("status", "in", "(delivered,returned,lost,cancelled)")
    .not("cn_number", "is", null);
  if (error) throw new Error(`load shipments for ${courier} tracking poll failed: ${error.message}`);

  // Only shipments whose status actually moved need any work. Resolving
  // that up front lets every subsequent read be batched over exactly the
  // affected rows instead of issuing per-shipment queries inside the loop.
  const changed = (shipments ?? []).flatMap((shipment) => {
    const latest = shipment.cn_number ? latestByCn.get(shipment.cn_number) : undefined;
    return !latest || latest.status === shipment.status ? [] : [{ shipment, latest }];
  });

  let updated = 0;

  if (changed.length > 0) {
    // One query for every affected order, replacing a per-shipment select.
    const orderIds = [...new Set(changed.map((c) => c.shipment.order_id).filter(Boolean))];
    const { data: orders } = await supabase
      .from("orders")
      .select("id, status")
      .in("id", orderIds);
    const orderById = new Map((orders ?? []).map((o) => [o.id, o as { id: string; status: OrderStatus }]));

    const timelineRows: Record<string, unknown>[] = [];
    /** Order ids to move to each target status, so the writes group into one query per status. */
    const ordersByTargetStatus = new Map<OrderStatus, string[]>();
    const returnedOrderIds: string[] = [];
    const releaseHoldOrderIds: string[] = [];

    for (const { shipment, latest } of changed) {
      const shipmentUpdate: Record<string, unknown> = {
        status: latest.status,
        status_raw: latest.statusRaw,
        last_polled_at: new Date().toISOString(),
      };
      if (latest.status === "delivered" && latest.deliveryDate) shipmentUpdate.delivered_at = latest.deliveryDate;
      if (latest.status === "returned" && latest.deliveryDate) shipmentUpdate.returned_at = latest.deliveryDate;

      // Stays per-shipment: each row gets different values.
      const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
      if (updateError) continue;
      updated += 1;

      const order = orderById.get(shipment.order_id);
      const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[latest.status];
      if (order && targetOrderStatus && canTransitionOrderStatus(order.status, targetOrderStatus)) {
        const bucket = ordersByTargetStatus.get(targetOrderStatus);
        if (bucket) bucket.push(order.id);
        else ordersByTargetStatus.set(targetOrderStatus, [order.id]);
        if (targetOrderStatus === "returned") returnedOrderIds.push(order.id);
        if (targetOrderStatus === "cancelled" && INVENTORY_COMMITTED_STATUSES.includes(order.status)) {
          releaseHoldOrderIds.push(order.id);
        }
      }

      timelineRows.push({
        order_id: shipment.order_id,
        event: "shipment_status_changed",
        detail: { courier, cn_number: shipment.cn_number, status: latest.status, status_raw: latest.statusRaw },
        actor: "system:courier-tracking-poll",
      });
    }

    // At most one query per distinct target status (~6 possible) rather
    // than one per order.
    for (const [targetStatus, ids] of ordersByTargetStatus) {
      await supabase.from("orders").update({ status: targetStatus }).in("id", ids);
    }

    if (timelineRows.length > 0) {
      await supabase.from("order_timeline").insert(timelineRows);
    }

    await releaseInventoryForReturnedOrders(supabase, returnedOrderIds);
    await releaseInventoryForReturnedOrders(supabase, releaseHoldOrderIds);
  }

  return { scanned: shipments?.length ?? 0, changed: changed.length, updated };
}

async function fetchLeopardsLatestByCn(client: LeopardsClient, fromDate: string, toDate: string): Promise<Map<string, LatestStatus>> {
  const statuses = await client.getLastStatusByDateRange(fromDate, toDate);
  return new Map(statuses.map((s) => [s.cnNumber, { status: s.status, statusRaw: s.statusRaw, deliveryDate: s.deliveryDate }]));
}

/**
 * Polls every connected courier for its non-terminal shipments' latest
 * status. Leopards and PostEx are independent: one being disconnected, or
 * one bulk-status call failing, must not prevent the other from being
 * polled -- each courier's own errors are caught and logged rather than
 * aborting the whole run.
 */
export async function runCourierTrackingPoll(supabase: SupabaseClient): Promise<void> {
  const fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const toDate = new Date().toISOString().slice(0, 10);

  const [leopards, postex] = await Promise.all([getConnectedLeopardsClient(supabase), getConnectedPostExClient(supabase)]);

  const results: Record<string, { scanned: number; changed: number; updated: number } | { error: string }> = {};

  if (leopards) {
    try {
      const latestByCn = await fetchLeopardsLatestByCn(leopards, fromDate, toDate);
      results.leopards = await pollCourier(supabase, "leopards", latestByCn);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", "worker.courier-tracking-poll", "leopards poll failed", { error: message });
      results.leopards = { error: message };
    }
  }

  if (postex) {
    try {
      const outcome = await reconcilePostExPortalShipments(supabase, supabase, postex, {
        fromDate,
        toDate,
        actor: "system:courier-tracking-poll",
        onReleaseCommittedHold: async (orderId) => {
          await releaseInventoryForReturnedOrders(supabase, [orderId]);
        },
      });
      results.postex = {
        scanned: outcome.scanned,
        changed: outcome.updated + outcome.imported,
        updated: outcome.updated + outcome.imported,
        imported: outcome.imported,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", "worker.courier-tracking-poll", "postex poll failed", { error: message });
      results.postex = { error: message };
    }
  }

  log("info", "worker.courier-tracking-poll", "poll complete", results);
}
