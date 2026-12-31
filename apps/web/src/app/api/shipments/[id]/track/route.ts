import { NextResponse } from "next/server";
import { canTransitionOrderStatus, type OrderStatus, type ShipmentStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { COURIER_DISPLAY_NAMES, getConnectedLeopardsClient, getConnectedPostExClient, getConnectedTCSClient, getConnectedTraxClient, type BookableCourier } from "@fabble/couriers";
import { releaseInventoryOnReturn } from "@/lib/inventory";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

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
 * POST /api/shipments/:id/track — refresh tracking for a shipment from its
 * courier (spec 5.5). Supports Leopards, PostEx, TCS and Trax. Appends to
 * `tracking_history`, updates `status`/`status_raw`/`last_polled_at` (and
 * `delivered_at`/`returned_at` on terminal statuses), advances the parent
 * order's status when the transition is legal, and writes an
 * `order_timeline` event on status change.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: shipment, error: loadError } = await supabase
    .from("shipments")
    .select("id, order_id, courier, cn_number, status, tracking_history")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!shipment) return apiError(404, "NOT_FOUND", "Shipment not found.");
  if (!shipment.cn_number) return apiError(400, "NO_CN", "Shipment has no consignment number to track.");

  if (
    shipment.courier !== "leopards" &&
    shipment.courier !== "postex" &&
    shipment.courier !== "tcs" &&
    shipment.courier !== "trax"
  ) {
    return apiError(501, "NOT_IMPLEMENTED", `Tracking for '${shipment.courier}' is not yet implemented.`);
  }

  const courierClient = await (shipment.courier === "postex"
    ? getConnectedPostExClient(supabase)
    : shipment.courier === "tcs"
      ? getConnectedTCSClient(supabase)
      : shipment.courier === "trax"
        ? getConnectedTraxClient(supabase)
        : getConnectedLeopardsClient(supabase));
  if (!courierClient) {
    const label = COURIER_DISPLAY_NAMES[shipment.courier as BookableCourier];
    return apiError(503, "COURIER_UNAVAILABLE", `${label} is not connected. Connect it in Settings → Integrations.`);
  }

  let updates;
  try {
    updates = await courierClient.track(shipment.cn_number);
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Courier tracking failed.");
  }

  if (updates.length === 0) {
    await supabase.from("shipments").update({ last_polled_at: new Date().toISOString() }).eq("id", shipment.id);
    return NextResponse.json({ updated: false });
  }

  const latest = updates[updates.length - 1]!;
  const existingHistory = Array.isArray(shipment.tracking_history) ? shipment.tracking_history : [];
  // Preserve unknown raw events without recording the placeholder fallback
  // as an actual in-transit event in the shipment journey.
  const history = [...existingHistory, ...updates.map((update) =>
    update.statusKnown === false ? { ...update, status: null } : update,
  )];

  if (latest.statusKnown === false) {
    const { error } = await supabase.from("shipments").update({
      status_raw: latest.statusRaw,
      tracking_history: history,
      last_polled_at: new Date().toISOString(),
    }).eq("id", shipment.id);
    if (error) return apiError(500, "DB_ERROR", error.message);
    return apiError(422, "UNKNOWN_COURIER_STATUS", `Courier status '${latest.statusRaw || "(empty)"}' is not recognized. The previous status was kept.`);
  }

  const shipmentUpdate: Record<string, unknown> = {
    status: latest.status,
    status_raw: latest.statusRaw,
    tracking_history: history,
    last_polled_at: new Date().toISOString(),
  };
  if (latest.status === "delivered") shipmentUpdate.delivered_at = latest.timestamp;
  if (latest.status === "returned") shipmentUpdate.returned_at = latest.timestamp;

  const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  if (latest.status !== shipment.status) {
    const { data: order } = await supabase
      .from("orders")
      .select("id, status")
      .eq("id", shipment.order_id)
      .maybeSingle();

    const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[latest.status];
    if (order && targetOrderStatus && canTransitionOrderStatus(order.status as OrderStatus, targetOrderStatus)) {
      await supabase.from("orders").update({ status: targetOrderStatus }).eq("id", order.id);
      // The committed-inventory hold placed at confirm-time is never
      // released except on cancel -- a courier-confirmed return means the
      // stock is physically back, so release it here too.
      if (targetOrderStatus === "returned") {
        await releaseInventoryOnReturn(createAdminClient(), order.id);
      }
    }

    await supabase.from("order_timeline").insert({
      order_id: shipment.order_id,
      event: "shipment_status_changed",
      detail: { courier: shipment.courier, cn_number: shipment.cn_number, status: latest.status, status_raw: latest.statusRaw },
      actor: `user:${check.auth.user.id}`,
    });
  }

  return NextResponse.json({ updated: true, status: latest.status });
}
