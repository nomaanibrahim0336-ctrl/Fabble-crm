import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  applyPoolActionForOrderTransition,
  getConnectedLeopardsClient,
  getConnectedPostExClient,
  reconcileLeopardsPortalShipments,
  reconcilePostExPortalShipments,
} from "@fabble/couriers";
import { log, type AutomationQueueJob, type OrderStatus } from "@fabble/shared";

import { enqueueShipmentAutomationTrigger } from "./automations/enqueue-shipment-trigger";

/**
 * Real implementation of the previously-stubbed `courier-tracking-poll`
 * queue (spec 5.5's active-polling fallback for missed courier webhooks).
 * Now covers both Leopards and PostEx via portal reconcile (bulk last-status
 * plus import of portal-only CNs).
 */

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
 * Live Inventory (spec: 3-pool tracking) — applies the Warehouse/Courier/
 * Return pool movement implied by a courier-driven order status transition.
 * Thin wrapper around the shared `@fabble/couriers` helper so every call
 * site in this file (and the direct webhook handlers) passes the worker's
 * service-role client the same way `onReleaseCommittedHold` already does.
 */
async function onOrderStatusApplied(
  admin: SupabaseClient,
  orderId: string,
  targetOrderStatus: OrderStatus,
  automationsQueue?: Queue<AutomationQueueJob>,
): Promise<void> {
  await applyPoolActionForOrderTransition(admin, orderId, targetOrderStatus);
  await enqueueShipmentAutomationTrigger(automationsQueue, orderId, targetOrderStatus);
}

/**
 * Polls every connected courier for its non-terminal shipments' latest
 * status. Leopards and PostEx are independent: one being disconnected, or
 * one bulk-status call failing, must not prevent the other from being
 * polled -- each courier's own errors are caught and logged rather than
 * aborting the whole run.
 */
export async function runCourierTrackingPoll(
  supabase: SupabaseClient,
  automationsQueue?: Queue<AutomationQueueJob>,
): Promise<void> {
  const fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const toDate = new Date().toISOString().slice(0, 10);

  const [leopards, postex] = await Promise.all([getConnectedLeopardsClient(supabase), getConnectedPostExClient(supabase)]);

  const results: Record<
    string,
    { scanned: number; changed: number; updated: number; imported: number; warning?: string } | { error: string }
  > = {};

  if (leopards) {
    try {
      const outcome = await reconcileLeopardsPortalShipments(supabase, supabase, leopards, {
        fromDate,
        toDate,
        actor: "system:courier-tracking-poll",
        onReleaseCommittedHold: async (orderId) => {
          await releaseInventoryForReturnedOrders(supabase, [orderId]);
        },
        onOrderStatusApplied: (orderId, targetOrderStatus) =>
          onOrderStatusApplied(supabase, orderId, targetOrderStatus, automationsQueue),
      });
      results.leopards = {
        scanned: outcome.scanned,
        changed: outcome.updated + outcome.imported,
        updated: outcome.updated + outcome.imported,
        imported: outcome.imported,
        ...(outcome.error ? { warning: outcome.error } : {}),
      };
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
        onOrderStatusApplied: (orderId, targetOrderStatus) =>
          onOrderStatusApplied(supabase, orderId, targetOrderStatus, automationsQueue),
      });
      results.postex = {
        scanned: outcome.scanned,
        changed: outcome.updated + outcome.imported,
        updated: outcome.updated + outcome.imported,
        imported: outcome.imported,
        ...(outcome.error ? { warning: outcome.error } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", "worker.courier-tracking-poll", "postex poll failed", { error: message });
      results.postex = { error: message };
    }
  }

  log("info", "worker.courier-tracking-poll", "poll complete", results);
}
