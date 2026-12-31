import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  canTransitionOrderStatus,
  createLogger,
  INVENTORY_COMMITTED_STATUSES,
  resolvePostExStatus,
  SHIPMENT_TERMINAL_STATUSES,
  type AutomationQueueJob,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

import { appendObservedStatus, applyPoolActionForOrderTransition, getConnectedPostExClient, reconcileSinglePostExTracking } from "@fabble/couriers";

import { enqueueShipmentAutomationTrigger } from "../automations/enqueue-shipment-trigger";
import { releaseInventoryForReturnedOrders } from "../courier-tracking-poll";

const log = createLogger("worker.postex");

const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
  cancelled: "cancelled",
};

const historyItemSchema = z.object({
  transactionStatusMessage: z.string().optional(),
  transactionStatusMessageCode: z.string().optional(),
});

const postexRecordSchema = z.object({
  trackingNumber: z.string().optional(),
  transactionStatus: z.string().optional(),
  transactionStatusMessage: z.string().optional(),
  orderDeliveryDate: z.string().optional(),
  transactionStatusHistory: z.array(historyItemSchema).optional(),
});

type PostExUpdate = {
  trackingNumber: string;
  statusRaw: string;
  statusCode?: string;
  deliveryDate?: string | null;
};

export async function dispatchPostExTopic(
  topic: string,
  payload: unknown,
  supabase: SupabaseClient,
  automationsQueue?: Queue<AutomationQueueJob>,
): Promise<void> {
  const updates = extractPostExUpdates(payload);
  if (updates.length === 0) {
    log("warn", "postex webhook payload had no tracking updates, marking processed", { topic });
    return;
  }

  const returnedOrderIds: string[] = [];
  const releaseHoldOrderIds: string[] = [];

  for (const update of updates) {
    const status = resolvePostExStatus(update.statusRaw, update.statusCode);

    const { data: shipment } = await supabase
      .from("shipments")
      .select("id, order_id, status, status_raw, tracking_history")
      .eq("courier", "postex")
      .eq("cn_number", update.trackingNumber)
      .maybeSingle<{ id: string; order_id: string; status: ShipmentStatus; status_raw: string | null; tracking_history: unknown }>();
    if (!status) {
      log("warn", "unrecognized PostEx status", { statusRaw: update.statusRaw, statusCode: update.statusCode });
      if (shipment) await supabase.from("shipments").update({ status_raw: update.statusRaw, last_polled_at: new Date().toISOString() }).eq("id", shipment.id);
      continue;
    }
    if (!shipment) {
      const client = await getConnectedPostExClient(supabase);
      if (client) {
        try {
          await reconcileSinglePostExTracking(
            supabase,
            supabase,
            client,
            update.trackingNumber,
            "system:postex-webhook",
            async (orderId) => {
              await releaseInventoryForReturnedOrders(supabase, [orderId]);
            },
            async (orderId, targetOrderStatus) => {
              await applyPoolActionForOrderTransition(supabase, orderId, targetOrderStatus);
              await enqueueShipmentAutomationTrigger(automationsQueue, orderId, targetOrderStatus);
            },
          );
        } catch (err) {
          log("error", "postex webhook import failed", {
            trackingNumber: update.trackingNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      continue;
    }
    if (shipment.status === status) {
      if (shipment.status_raw !== update.statusRaw) {
        const observedAt = new Date().toISOString();
        await supabase.from("shipments").update({ status_raw: update.statusRaw, last_polled_at: observedAt,
          tracking_history: appendObservedStatus(shipment.tracking_history, { status, statusRaw: update.statusRaw, description: update.statusRaw, timestamp: observedAt }),
        }).eq("id", shipment.id);
      }
      continue;
    }
    if (SHIPMENT_TERMINAL_STATUSES.includes(shipment.status)) continue;

    const shipmentUpdate: Record<string, unknown> = {
      status,
      status_raw: update.statusRaw,
      last_polled_at: new Date().toISOString(),
      tracking_history: appendObservedStatus(shipment.tracking_history, { status, statusRaw: update.statusRaw, description: update.statusRaw, timestamp: new Date().toISOString() }),
    };
    if (status === "delivered") {
      shipmentUpdate.delivered_at = update.deliveryDate ?? new Date().toISOString();
    }
    if (status === "returned") {
      shipmentUpdate.returned_at = update.deliveryDate ?? new Date().toISOString();
    }

    const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
    if (updateError) {
      log("error", "failed to update shipment from postex webhook", { shipmentId: shipment.id, error: updateError.message });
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
      if (targetOrderStatus === "returned") returnedOrderIds.push(order.id);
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
        courier: "postex",
        cn_number: update.trackingNumber,
        status,
        status_raw: update.statusRaw,
        status_code: update.statusCode ?? null,
      },
      actor: "system:postex-webhook",
    });
  }

  if (returnedOrderIds.length > 0) {
    await releaseInventoryForReturnedOrders(supabase, returnedOrderIds);
  }
  if (releaseHoldOrderIds.length > 0) {
    await releaseInventoryForReturnedOrders(supabase, releaseHoldOrderIds);
  }

  log("info", "processed postex status push", { topic, items: updates.length });
}

function extractPostExUpdates(payload: unknown): PostExUpdate[] {
  const candidates: unknown[] = [];
  if (payload && typeof payload === "object") {
    const root = payload as Record<string, unknown>;
    candidates.push(root);
    if (Array.isArray(root.dist)) candidates.push(...root.dist);
    if (Array.isArray(root.data)) candidates.push(...root.data);
  }

  const updates: PostExUpdate[] = [];
  for (const item of candidates) {
    const objectRecord = extractRecord(item);
    if (!objectRecord) continue;
    const parsed = postexRecordSchema.safeParse(objectRecord);
    if (!parsed.success) continue;
    const record = parsed.data;
    const trackingNumber = record.trackingNumber;
    if (!trackingNumber) continue;

    const latestHistory = record.transactionStatusHistory?.at(-1);
    const statusRaw =
      latestHistory?.transactionStatusMessage ??
      record.transactionStatusMessage ??
      record.transactionStatus ??
      "";
    if (!statusRaw) continue;

    const statusCode = latestHistory?.transactionStatusMessageCode;
    updates.push({
      trackingNumber,
      statusRaw,
      statusCode,
      deliveryDate: record.orderDeliveryDate ?? null,
    });
  }

  return updates;
}

function extractRecord(entry: unknown): unknown {
  if (!entry || typeof entry !== "object") return null;
  const objectEntry = entry as Record<string, unknown>;
  if (objectEntry.trackingResponse && typeof objectEntry.trackingResponse === "object") {
    return objectEntry.trackingResponse;
  }
  return objectEntry;
}
