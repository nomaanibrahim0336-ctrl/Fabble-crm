import type { SupabaseClient } from "@supabase/supabase-js";
import {
  byteaToBuffer,
  canTransitionOrderStatus,
  decryptCredentials,
  getEncryptionKeyFromEnv,
  normalizeLeopardsStatus,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

const LEOPARDS_BASE_URL = "https://merchantapi.leopardscourier.com/api";

interface LeopardsCredentials {
  api_key: string;
  api_password: string;
}

/**
 * Real implementation of the previously-stubbed `courier-tracking-poll`
 * queue (spec 5.5's active-polling fallback for missed courier webhooks).
 * Deliberately Leopards-only for now: the courier client classes
 * (LeopardsClient/PostExClient) live in apps/web/src/lib/couriers, which
 * this worker cannot import (separate app, no shared path). Rather than
 * duplicate PostEx's larger client surface too under time pressure, this
 * ports only the minimal Leopards bulk-status HTTP call + the same
 * reconciliation logic already used by apps/web's
 * `/api/shipments/sync` and `/api/shipments/:id/track` routes. PostEx
 * shipments still rely on the manual "Sync now" button and Leopards' own
 * Push API webhook until a shared courier-client package makes a
 * worker-side PostEx poller safe to add without duplicating that client.
 */

/** Shipment statuses that map onto an order status of the same name (mirrors apps/web's shipments/sync/route.ts). */
const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
};

async function getConnectedLeopardsCredentials(supabase: SupabaseClient): Promise<LeopardsCredentials | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "leopards")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();
  if (error || !data || data.status !== "connected") return null;

  const envelope = byteaToBuffer(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as LeopardsCredentials;
  if (!credentials.api_key || !credentials.api_password) return null;
  return credentials;
}

interface LeopardsLastStatus {
  cnNumber: string;
  status: ShipmentStatus;
  statusRaw: string;
  deliveryDate: string | null;
}

/** `getBookedPacketLastStatus/format/json/` -- same endpoint apps/web's LeopardsClient uses for the manual "Sync now" bulk refresh. */
async function fetchLeopardsLastStatuses(
  credentials: LeopardsCredentials,
  fromDate: string,
  toDate: string,
): Promise<LeopardsLastStatus[]> {
  const query = new URLSearchParams({
    api_key: credentials.api_key,
    api_password: credentials.api_password,
    from_date: fromDate,
    to_date: toDate,
  });
  const response = await fetch(`${LEOPARDS_BASE_URL}/getBookedPacketLastStatus/format/json/?${query.toString()}`);
  const text = await response.text();
  const json = (() => {
    try {
      return JSON.parse(text) as {
        status: number;
        error?: string;
        packet_list?: { tracking_number: string; booked_packet_status?: string; delivery_date?: string }[];
      };
    } catch {
      return null;
    }
  })();
  if (!response.ok || json === null) {
    throw new Error(`Leopards getBookedPacketLastStatus failed (${response.status}).`);
  }
  if (Number(json.status) !== 1) {
    throw new Error(json.error || "Leopards getBookedPacketLastStatus reported failure.");
  }
  return (json.packet_list ?? []).map((p) => ({
    cnNumber: p.tracking_number,
    status: normalizeLeopardsStatus(p.booked_packet_status ?? ""),
    statusRaw: p.booked_packet_status ?? "",
    deliveryDate: p.delivery_date ?? null,
  }));
}

/** Releases the committed-inventory hold for every item on an order (mirrors apps/web's lib/inventory.ts releaseInventoryOnReturn). */
async function releaseInventoryOnReturn(admin: SupabaseClient, orderId: string): Promise<void> {
  const { data: items } = await admin.from("order_items").select("variant_id, quantity").eq("order_id", orderId);
  const { data: defaultLocation } = await admin.from("locations").select("id").eq("is_default", true).maybeSingle<{ id: string }>();
  if (!defaultLocation) return;
  for (const item of items ?? []) {
    if (!item.variant_id) continue;
    const { data: level } = await admin
      .from("inventory_levels")
      .select("id, committed")
      .eq("variant_id", item.variant_id)
      .eq("location_id", defaultLocation.id)
      .maybeSingle<{ id: string; committed: number }>();
    if (level) {
      await admin
        .from("inventory_levels")
        .update({ committed: Math.max(0, level.committed - item.quantity) })
        .eq("id", level.id);
    }
  }
}

/**
 * Polls Leopards for every non-terminal shipment's latest status and
 * applies the same reconciliation apps/web's manual "Sync now" does, so a
 * missed/failed Push API webhook eventually self-heals instead of leaving
 * a shipment silently stuck reporting a stale status forever.
 */
export async function runCourierTrackingPoll(supabase: SupabaseClient): Promise<void> {
  const credentials = await getConnectedLeopardsCredentials(supabase);
  if (!credentials) return; // Leopards not connected -- nothing to poll.

  const fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const toDate = new Date().toISOString().slice(0, 10);
  const statuses = await fetchLeopardsLastStatuses(credentials, fromDate, toDate);
  const byCn = new Map(statuses.map((s) => [s.cnNumber, s]));

  const { data: shipments, error } = await supabase
    .from("shipments")
    .select("id, order_id, cn_number, status")
    .eq("courier", "leopards")
    .not("status", "in", "(delivered,returned,lost,cancelled)")
    .not("cn_number", "is", null);
  if (error) throw new Error(`load shipments for tracking poll failed: ${error.message}`);

  let updated = 0;
  for (const shipment of shipments ?? []) {
    const latest = shipment.cn_number ? byCn.get(shipment.cn_number) : undefined;
    if (!latest || latest.status === shipment.status) continue;

    const shipmentUpdate: Record<string, unknown> = {
      status: latest.status,
      status_raw: latest.statusRaw,
      last_polled_at: new Date().toISOString(),
    };
    if (latest.status === "delivered" && latest.deliveryDate) shipmentUpdate.delivered_at = latest.deliveryDate;
    if (latest.status === "returned" && latest.deliveryDate) shipmentUpdate.returned_at = latest.deliveryDate;

    const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
    if (updateError) continue;
    updated += 1;

    const { data: order } = await supabase
      .from("orders")
      .select("id, status")
      .eq("id", shipment.order_id)
      .maybeSingle<{ id: string; status: OrderStatus }>();
    const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[latest.status];
    if (order && targetOrderStatus && canTransitionOrderStatus(order.status, targetOrderStatus)) {
      await supabase.from("orders").update({ status: targetOrderStatus }).eq("id", order.id);
      if (targetOrderStatus === "returned") {
        await releaseInventoryOnReturn(supabase, order.id);
      }
    }

    await supabase.from("order_timeline").insert({
      order_id: shipment.order_id,
      event: "shipment_status_changed",
      detail: { courier: "leopards", cn_number: shipment.cn_number, status: latest.status, status_raw: latest.statusRaw },
      actor: "system:courier-tracking-poll",
    });
  }

  console.log(
    JSON.stringify({
      at: "worker.courier-tracking-poll",
      level: "info",
      message: "poll complete",
      scanned: shipments?.length ?? 0,
      updated,
    }),
  );
}
