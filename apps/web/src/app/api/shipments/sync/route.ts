import { NextResponse } from "next/server";
import { canTransitionOrderStatus, type OrderStatus, type ShipmentStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Shipment statuses that map onto an order status of the same name. */
const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
};

/**
 * POST /api/shipments/sync — manual "Sync now" bulk refresh for Leopards
 * shipments (spec 5.5). Calls `getBookedPacketLastStatus` once for every
 * non-terminal Leopards shipment booked in the last 30 days, instead of
 * tracking each CN individually, and applies the same status/order-timeline
 * update logic as `/api/shipments/:id/track`.
 */
export async function POST() {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  const fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const toDate = new Date().toISOString().slice(0, 10);

  let statuses;
  try {
    statuses = await leopards.getLastStatusByDateRange(fromDate, toDate);
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Courier sync failed.");
  }

  const byCn = new Map(statuses.map((s) => [s.cnNumber, s]));

  const { data: shipments, error: loadError } = await supabase
    .from("shipments")
    .select("id, order_id, cn_number, status")
    .eq("courier", "leopards")
    .not("status", "in", "(delivered,returned,lost,cancelled)")
    .not("cn_number", "is", null);
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);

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
      .maybeSingle();
    const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[latest.status];
    if (order && targetOrderStatus && canTransitionOrderStatus(order.status as OrderStatus, targetOrderStatus)) {
      await supabase.from("orders").update({ status: targetOrderStatus }).eq("id", order.id);
    }

    await supabase.from("order_timeline").insert({
      order_id: shipment.order_id,
      event: "shipment_status_changed",
      detail: { courier: "leopards", cn_number: shipment.cn_number, status: latest.status, status_raw: latest.statusRaw },
      actor: `user:${check.auth.user.id}`,
    });
  }

  return NextResponse.json({ scanned: shipments?.length ?? 0, updated });
}
