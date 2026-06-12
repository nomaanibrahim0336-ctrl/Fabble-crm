import { NextResponse } from "next/server";
import { canTransitionOrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/orders/:id/book-courier — book a Leopards shipment for a packed
 * order (spec 5.5.1 / 6.2 / 6.7).
 *
 * Body: `{ weight_grams: number, pieces?: number }`. Requires the order to
 * be in `packed` status (legal transition to `booked`) with a complete
 * shipping address. Looks up the destination city via Leopards'
 * `getAllCities`, books the packet, inserts a `shipments` row, transitions
 * the order to `booked`, and appends a `shipment_booked` timeline event.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const weightGrams = body && typeof body.weight_grams === "number" ? body.weight_grams : null;
  const pieces = body && typeof body.pieces === "number" && body.pieces > 0 ? body.pieces : 1;
  if (!weightGrams || !Number.isFinite(weightGrams) || weightGrams <= 0) {
    return apiError(400, "INVALID_BODY", "'weight_grams' must be a positive number.");
  }

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, order_number, status, total, shipping_name, shipping_phone, shipping_address, shipping_city")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order) return apiError(404, "NOT_FOUND", "Order not found.");

  if (!canTransitionOrderStatus(order.status, "booked")) {
    return apiError(409, "INVALID_TRANSITION", `Order in status '${order.status}' cannot be booked.`);
  }

  if (!order.shipping_name || !order.shipping_phone || !order.shipping_address || !order.shipping_city) {
    return apiError(400, "INCOMPLETE_SHIPPING", "Order is missing a complete shipping address.");
  }

  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  let cityId: string | null;
  try {
    cityId = await leopards.findCityId(order.shipping_city);
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to look up Leopards city.");
  }
  if (!cityId) {
    return apiError(
      400,
      "UNKNOWN_CITY",
      `Could not match shipping city '${order.shipping_city}' to a Leopards city.`,
    );
  }

  let booking;
  try {
    booking = await leopards.bookShipment({
      consigneeName: order.shipping_name,
      consigneePhone: order.shipping_phone,
      consigneeAddress: order.shipping_address,
      destinationCityId: cityId,
      codAmount: Number(order.total ?? 0),
      weightGrams,
      pieces,
      orderRef: order.order_number ?? order.id,
    });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Leopards booking failed.");
  }

  const { data: shipment, error: shipmentError } = await supabase
    .from("shipments")
    .insert({
      order_id: order.id,
      courier: "leopards",
      cn_number: booking.cnNumber,
      label_url: booking.labelUrl,
      cod_amount: order.total,
      weight_grams: weightGrams,
      pieces,
      status: "booked",
      status_raw: "Booked",
    })
    .select("*")
    .single();
  if (shipmentError) return apiError(500, "DB_ERROR", shipmentError.message);

  const { data: updatedOrder, error: updateError } = await supabase
    .from("orders")
    .update({ status: "booked" })
    .eq("id", order.id)
    .select("*")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "shipment_booked",
    detail: { courier: "leopards", cn_number: booking.cnNumber },
    actor: `user:${check.auth.user.id}`,
  });

  await enqueueAutomationTrigger({ trigger: "shipment.booked", entityId: order.id });

  return NextResponse.json({ order: updatedOrder, shipment });
}
