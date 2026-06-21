import { NextResponse } from "next/server";
import { canTransitionOrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import {
  bookCourierShipment,
  CourierUnavailableError,
  UnknownCityError,
  type BookableCourier,
  type CourierBookingResult,
} from "@/lib/couriers";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/orders/:id/book-courier — book a courier shipment for a packed
 * order (spec 5.5 / 6.2 / 6.7).
 *
 * Body: `{ weight_grams: number, pieces?: number, courier?: "leopards" | "postex" | "tcs" | "trax" }`.
 * Requires the order to be in `packed` status (legal transition to `booked`)
 * with a complete shipping address. Books the shipment with the selected
 * courier (Leopards by default), inserts a `shipments` row, transitions the
 * order to `booked`, and appends a `shipment_booked` timeline event.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const weightGrams = body && typeof body.weight_grams === "number" ? body.weight_grams : null;
  const pieces = body && typeof body.pieces === "number" && body.pieces > 0 ? body.pieces : 1;
  const requestedCourier = body?.courier;
  const courier: BookableCourier =
    requestedCourier === "postex" || requestedCourier === "tcs" || requestedCourier === "trax"
      ? requestedCourier
      : "leopards";
  const destinationCityId = typeof body?.destination_city_id === "string" ? body.destination_city_id : undefined;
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

  let booking: CourierBookingResult;
  try {
    booking = await bookCourierShipment(supabase, courier, {
      consigneeName: order.shipping_name,
      consigneePhone: order.shipping_phone,
      consigneeAddress: order.shipping_address,
      shippingCity: order.shipping_city,
      codAmount: Number(order.total ?? 0),
      weightGrams,
      pieces,
      orderRef: order.order_number ?? order.id,
      destinationCityId,
    });
  } catch (err) {
    if (err instanceof CourierUnavailableError) {
      return apiError(503, "COURIER_UNAVAILABLE", err.message);
    }
    if (err instanceof UnknownCityError) {
      return apiError(400, "UNKNOWN_CITY", err.message);
    }
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Courier booking failed.");
  }

  const { data: shipment, error: shipmentError } = await supabase
    .from("shipments")
    .insert({
      order_id: order.id,
      courier,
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
    detail: { courier, cn_number: booking.cnNumber },
    actor: `user:${check.auth.user.id}`,
  });

  await enqueueAutomationTrigger({ trigger: "shipment.booked", entityId: order.id });

  return NextResponse.json({ order: updatedOrder, shipment });
}
