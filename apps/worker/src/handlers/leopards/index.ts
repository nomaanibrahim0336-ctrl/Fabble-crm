import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  canTransitionOrderStatus,
  createLogger,
  INVENTORY_COMMITTED_STATUSES,
  resolveLeopardsStatus,
  SHIPMENT_TERMINAL_STATUSES,
  type AutomationQueueJob,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

import { appendObservedStatus, applyPoolActionForOrderTransition, getConnectedLeopardsClient, reconcileSingleLeopardsTracking } from "@fabble/couriers";

import { enqueueShipmentAutomationTrigger } from "../automations/enqueue-shipment-trigger";
import { releaseInventoryForReturnedOrders } from "../courier-tracking-poll";

const log = createLogger("worker.leopards");

/** Shipment statuses that should also advance the order's status (mirrors the previous inline webhook route + this worker's courier-tracking-poll fallback). */
const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
  cancelled: "cancelled",
};

// Mirrors apps/web's route.ts validation -- the route already rejects
// anything that fails this shape before a row ever reaches `webhook_events`,
// so this is defense in depth against the untyped `jsonb` column rather
// than the primary check.
const pushItemSchema = z.object({
  cn_number: z.union([z.string(), z.number()]),
  status: z.string(),
  reason: z.string().nullish(),
  activity_date: z.string().nullish(),
});
const pushBodySchema = z.object({ data: z.array(pushItemSchema).min(1) });

/**
 * Dispatches a `leopards` `status_push` webhook payload -- the same
 * shipment/order/timeline reconciliation previously run inline in the web
 * app's webhook route (apps/web/src/app/api/webhooks/leopards/route.ts),
 * now moved here so a burst of pushes never blocks that route's response to
 * Leopards. Applies the same terminal-state guard and inventory-release
 * behavior as this worker's own `courier-tracking-poll` fallback.
 */
export async function dispatchLeopardsTopic(
  topic: string,
  payload: unknown,
  supabase: SupabaseClient,
  automationsQueue?: Queue<AutomationQueueJob>,
): Promise<void> {
  const parsed = pushBodySchema.safeParse(payload);
  if (!parsed.success) {
    log("warn", "leopards webhook payload failed schema validation, marking processed", {
      topic,
      issues: parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    });
    return;
  }

  const returnedOrderIds: string[] = [];
  const releaseHoldOrderIds: string[] = [];

  for (const item of parsed.data.data) {
    const cnNumber = String(item.cn_number);
    const status = resolveLeopardsStatus(item.status);

    let { data: shipment } = await supabase
      .from("shipments")
      .select("id, order_id, status, status_raw, tracking_history")
      .eq("courier", "leopards")
      .eq("cn_number", cnNumber)
      .maybeSingle<{ id: string; order_id: string; status: ShipmentStatus; status_raw: string | null; tracking_history: unknown }>();

    if (!status) {
      log("warn", "unrecognized Leopards status", { statusRaw: item.status });
      if (shipment) await supabase.from("shipments").update({ status_raw: item.status, last_polled_at: new Date().toISOString() }).eq("id", shipment.id);
      continue;
    }

    if (!shipment) {
      const client = await getConnectedLeopardsClient(supabase);
      if (client) {
        try {
          await reconcileSingleLeopardsTracking(supabase, supabase, client, cnNumber, "system:leopards-push", {
            pushStatusRaw: item.status,
            onReleaseCommittedHold: async (orderId) => {
              await releaseInventoryForReturnedOrders(supabase, [orderId]);
            },
            onOrderStatusApplied: async (orderId, targetOrderStatus) => {
              await applyPoolActionForOrderTransition(supabase, orderId, targetOrderStatus);
              await enqueueShipmentAutomationTrigger(automationsQueue, orderId, targetOrderStatus);
            },
          });
        } catch (err) {
          log("error", "leopards webhook import failed", {
            cnNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      ({ data: shipment } = await supabase
        .from("shipments")
        .select("id, order_id, status, status_raw, tracking_history")
        .eq("courier", "leopards")
        .eq("cn_number", cnNumber)
        .maybeSingle<{ id: string; order_id: string; status: ShipmentStatus; status_raw: string | null; tracking_history: unknown }>());
    }

    if (!shipment) continue;
    if (shipment.status === status) {
      const history = Array.isArray(shipment.tracking_history) ? shipment.tracking_history : [];
      const lastDescription = history.at(-1)?.description;
      if (shipment.status_raw !== item.status || (item.reason && item.reason !== lastDescription)) {
        const observedAt = new Date().toISOString();
        await supabase.from("shipments").update({ status_raw: item.status, last_polled_at: observedAt,
          tracking_history: appendObservedStatus(shipment.tracking_history, { status, statusRaw: item.status, description: item.reason ?? item.status, timestamp: item.activity_date || observedAt }),
        }).eq("id", shipment.id);
      }
      continue;
    }
    if (SHIPMENT_TERMINAL_STATUSES.includes(shipment.status)) continue;

    const shipmentUpdate: Record<string, unknown> = {
      status,
      status_raw: item.status,
      last_polled_at: new Date().toISOString(),
      tracking_history: appendObservedStatus(shipment.tracking_history, { status, statusRaw: item.status, description: item.reason ?? item.status, timestamp: item.activity_date || new Date().toISOString() }),
    };
    if (status === "delivered") shipmentUpdate.delivered_at = item.activity_date ?? new Date().toISOString();
    if (status === "returned") shipmentUpdate.returned_at = item.activity_date ?? new Date().toISOString();

    const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
    if (updateError) {
      log("error", "failed to update shipment from leopards push", { shipmentId: shipment.id, error: updateError.message });
      continue;
    }

    const { data: order } = await supabase
      .from("orders")
      .select("id, status")
      .eq("id", shipment.order_id)
      .maybeSingle<{ id: string; status: OrderStatus }>();
    const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[status];
    if (order && targetOrderStatus && canTransitionOrderStatus(order.status, targetOrderStatus)) {
      await supabase.from("orders").update({ status: targetOrderStatus }).eq("id", order.id);
      if (targetOrderStatus === "returned") {
        returnedOrderIds.push(order.id);
      }
      if (
        targetOrderStatus === "cancelled" &&
        INVENTORY_COMMITTED_STATUSES.includes(order.status)
      ) {
        releaseHoldOrderIds.push(order.id);
      }
      await applyPoolActionForOrderTransition(supabase, order.id, targetOrderStatus);
      await enqueueShipmentAutomationTrigger(automationsQueue, order.id, targetOrderStatus);
    }

    await supabase.from("order_timeline").insert({
      order_id: shipment.order_id,
      event: status === "cancelled" ? "shipment_cancelled" : "shipment_status_changed",
      detail: {
        courier: "leopards",
        cn_number: cnNumber,
        status,
        status_raw: item.status,
        reason: item.reason ?? null,
      },
      actor: "system:leopards-push",
    });
  }

  if (returnedOrderIds.length > 0) {
    await releaseInventoryForReturnedOrders(supabase, returnedOrderIds);
  }
  if (releaseHoldOrderIds.length > 0) {
    await releaseInventoryForReturnedOrders(supabase, releaseHoldOrderIds);
  }

  log("info", "processed leopards status push", { topic, items: parsed.data.data.length });
}
