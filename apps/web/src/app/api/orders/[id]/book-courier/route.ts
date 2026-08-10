import { NextResponse } from "next/server";
import { canTransitionOrderStatus, codCollectAmount, validatePieces, validateWeightGrams } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import {
  bookCourierShipment,
  CourierUnavailableError,
  UnknownCityError,
  type BookableCourier,
  type CourierBookingResult,
} from "@fabble/couriers";
import { insertAuditLog } from "@/lib/integrations";
import { applyHandoverForOrder } from "@/lib/inventory-pools";
import { clearLeopardsBookingError, recordLeopardsBookingFailure } from "@/lib/couriers/leopards-booking-health";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { enqueueCourierSyncOnActivity } from "@/lib/sync-always-live";
import { createAdminClient, createClient } from "@/lib/supabase/server";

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
  // Shared validators rather than inline checks: this route previously
  // accepted any positive `pieces` (so 2.7 or 1e9 reached the courier as a
  // real consignment) while /api/shipments required a positive integer. Same
  // input, two rules, one of them wrong.
  const piecesError = validatePieces(body?.pieces);
  if (piecesError) return apiError(400, "INVALID_BODY", piecesError);
  const pieces = body && typeof body.pieces === "number" ? body.pieces : 1;
  const requestedCourier = body?.courier;
  const courier: BookableCourier =
    requestedCourier === "postex" || requestedCourier === "tcs" || requestedCourier === "trax"
      ? requestedCourier
      : "leopards";
  const destinationCityId = typeof body?.destination_city_id === "string" ? body.destination_city_id : undefined;
  const postexCityName = typeof body?.postex_city_name === "string" ? body.postex_city_name.trim() : undefined;
  const requestedOrderType = body?.postex_order_type;
  const postexOrderType =
    requestedOrderType === "Reverse" || requestedOrderType === "Replacement" ? requestedOrderType : undefined;
  if (!weightGrams) {
    return apiError(400, "INVALID_BODY", "'weight_grams' must be a positive number.");
  }
  const weightError = validateWeightGrams(weightGrams);
  if (weightError) return apiError(400, "INVALID_BODY", weightError);

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, order_number, status, total, payment_method, shipping_name, shipping_phone, shipping_address, shipping_city")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order) return apiError(404, "NOT_FOUND", "Order not found.");

  // Only a COD order tells the courier to collect money on delivery. For any
  // other payment method (bank transfer / card / easypaisa / jazzcash), the
  // customer has already paid, so the courier's collect-amount must be 0 —
  // otherwise the rider would try to collect the full order total again.
  const codAmount = codCollectAmount(order);

  if (!canTransitionOrderStatus(order.status, "booked")) {
    return apiError(409, "INVALID_TRANSITION", `Order in status '${order.status}' cannot be booked.`);
  }

  if (!order.shipping_name || !order.shipping_phone || !order.shipping_address || !order.shipping_city) {
    return apiError(400, "INCOMPLETE_SHIPPING", "Order is missing a complete shipping address.");
  }

  // Claim the transition atomically BEFORE calling the courier: booking is a
  // real, non-cancellable external side effect (a physical CN/label at the
  // courier), so the race must be closed here — not after the call — or two
  // concurrent requests (double-click) both pass canTransitionOrderStatus
  // above and both book a real shipment for the same order. The optimistic
  // lock (`.eq("status","packed")`) means only the request that actually
  // flips a row proceeds; the loser gets 409 without ever calling the
  // courier.
  const { data: claimedOrder, error: claimError } = await supabase
    .from("orders")
    .update({ status: "booked" })
    .eq("id", order.id)
    .eq("status", order.status)
    .select("*")
    .maybeSingle();
  if (claimError) return apiError(500, "DB_ERROR", claimError.message);
  if (!claimedOrder) {
    return apiError(409, "INVALID_TRANSITION", "Order was already booked by another request.");
  }

  let booking: CourierBookingResult;
  try {
    booking = await bookCourierShipment(supabase, courier, {
      consigneeName: order.shipping_name,
      consigneePhone: order.shipping_phone,
      consigneeAddress: order.shipping_address,
      shippingCity: order.shipping_city,
      codAmount,
      weightGrams,
      pieces,
      orderRef: order.order_number ?? order.id,
      destinationCityId,
      postexOrderType,
      postexCityName: postexCityName || undefined,
    });
  } catch (err) {
    // Release the claim so the order is bookable again — the courier call
    // itself never went through.
    await supabase.from("orders").update({ status: order.status }).eq("id", order.id).eq("status", "booked");
    const message = err instanceof Error ? err.message : "Courier booking failed.";
    // Persist the failure so it's visible after the toast is gone — surfaced
    // on Settings → System Health's "Recent courier booking activity".
    await insertAuditLog(supabase, {
      user_id: check.auth.user.id,
      action: "courier.book_failed",
      entity_type: "order",
      entity_id: order.id,
      after: { courier, order_number: order.order_number, error: message },
    });
    if (err instanceof CourierUnavailableError) {
      return apiError(503, "COURIER_UNAVAILABLE", err.message);
    }
    if (err instanceof UnknownCityError) {
      return apiError(400, "UNKNOWN_CITY", err.message);
    }
    if (courier === "leopards") {
      await recordLeopardsBookingFailure(supabase, message);
    }
    return apiError(502, "COURIER_ERROR", message);
  }

  const { data: shipment, error: shipmentError } = await supabase
    .from("shipments")
    .insert({
      order_id: order.id,
      courier,
      cn_number: booking.cnNumber,
      label_url: booking.labelUrl,
      cod_amount: codAmount,
      weight_grams: weightGrams,
      pieces,
      status: "booked",
      status_raw: "Booked",
    })
    .select("*")
    .single();
  if (shipmentError) {
    // The courier already created a real CN at this point — do NOT revert
    // the order status (that would let a retry book a second, duplicate
    // shipment for the same courier CN). `booking.cnNumber` only lived in
    // this request's memory until now, so without persisting it here it
    // would be lost entirely on any crash/timeout before the client sees
    // this response — an order stuck 'booked' with a real courier CN that
    // exists nowhere in our system. The worker's booking-reconciliation
    // sweep reads this record back to self-heal the missing shipments row.
    await insertAuditLog(supabase, {
      user_id: check.auth.user.id,
      action: "courier.shipment_persist_failed",
      entity_type: "order",
      entity_id: order.id,
      after: {
        courier,
        order_number: order.order_number,
        cn_number: booking.cnNumber,
        label_url: booking.labelUrl,
        cod_amount: codAmount,
        weight_grams: weightGrams,
        pieces,
        error: shipmentError.message,
      },
    });
    return apiError(500, "DB_ERROR", shipmentError.message);
  }

  const updatedOrder = claimedOrder;

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "shipment_booked",
    detail: { courier, cn_number: booking.cnNumber },
    actor: `user:${check.auth.user.id}`,
  });

  await insertAuditLog(supabase, {
    user_id: check.auth.user.id,
    action: "courier.booked",
    entity_type: "order",
    entity_id: order.id,
    after: { courier, order_number: order.order_number, cn_number: booking.cnNumber, cod_amount: codAmount },
  });

  await enqueueAutomationTrigger({ trigger: "shipment.booked", entityId: order.id });

  // Live Inventory (3-pool tracking): the packed order physically leaves the
  // warehouse for the courier the moment booking succeeds — move it out of
  // the Warehouse pool and into Courier now, best-effort (see lib/inventory-pools).
  await applyHandoverForOrder(createAdminClient(), order.id, order.order_number ?? null);

  if (courier === "leopards") {
    await clearLeopardsBookingError(supabase);
  }
  void enqueueCourierSyncOnActivity();

  return NextResponse.json({ order: updatedOrder, shipment });
}
