import { NextResponse } from "next/server";
import { canTransitionOrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { bookCourierShipment, CourierUnavailableError, UnknownCityError, type BookableCourier } from "@/lib/couriers";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface BulkResult {
  order_id: string;
  ok: boolean;
  cn_number?: string;
  error?: string;
}

/**
 * POST /api/orders/bulk/book — bulk-book courier shipments for packed
 * orders (spec 6.2).
 *
 * Body: `{ order_ids: string[], weight_grams: number, pieces?: number, courier?: "leopards" | "postex" | "tcs" | "trax" }`.
 * Applies the same per-order checks as `POST /api/orders/:id/book-courier`
 * (legal `packed -> booked` transition, complete shipping address, city
 * lookup where applicable) against the selected courier (Leopards by
 * default). Failures for individual orders are reported per-order rather
 * than failing the whole batch.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const orderIds = body?.order_ids;
  if (!Array.isArray(orderIds) || orderIds.length === 0 || !orderIds.every((id) => typeof id === "string")) {
    return apiError(400, "INVALID_BODY", "'order_ids' must be a non-empty array of strings.");
  }
  const weightGrams = typeof body?.weight_grams === "number" ? body.weight_grams : null;
  const pieces = typeof body?.pieces === "number" && body.pieces > 0 ? body.pieces : 1;
  const requestedCourier = body?.courier;
  const courier: BookableCourier =
    requestedCourier === "postex" || requestedCourier === "tcs" || requestedCourier === "trax"
      ? requestedCourier
      : "leopards";
  if (!weightGrams || !Number.isFinite(weightGrams) || weightGrams <= 0) {
    return apiError(400, "INVALID_BODY", "'weight_grams' must be a positive number.");
  }

  const supabase = createClient();

  const { data: orders, error: loadError } = await supabase
    .from("orders")
    .select("id, order_number, status, total, shipping_name, shipping_phone, shipping_address, shipping_city")
    .in("id", orderIds as string[]);
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);

  const orderById = new Map((orders ?? []).map((o) => [o.id, o]));
  const results: BulkResult[] = [];

  for (const orderId of orderIds as string[]) {
    const order = orderById.get(orderId);
    if (!order) {
      results.push({ order_id: orderId, ok: false, error: "Order not found." });
      continue;
    }
    if (!canTransitionOrderStatus(order.status, "booked")) {
      results.push({ order_id: orderId, ok: false, error: `Order in status '${order.status}' cannot be booked.` });
      continue;
    }
    if (!order.shipping_name || !order.shipping_phone || !order.shipping_address || !order.shipping_city) {
      results.push({ order_id: orderId, ok: false, error: "Missing a complete shipping address." });
      continue;
    }

    let booking;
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
      });
    } catch (err) {
      if (err instanceof CourierUnavailableError || err instanceof UnknownCityError) {
        results.push({ order_id: orderId, ok: false, error: err.message });
        continue;
      }
      results.push({ order_id: orderId, ok: false, error: err instanceof Error ? err.message : "Courier booking failed." });
      continue;
    }

    const { error: shipmentError } = await supabase.from("shipments").insert({
      order_id: order.id,
      courier,
      cn_number: booking.cnNumber,
      label_url: booking.labelUrl,
      cod_amount: order.total,
      weight_grams: weightGrams,
      pieces,
      status: "booked",
      status_raw: "Booked",
    });
    if (shipmentError) {
      results.push({ order_id: orderId, ok: false, error: shipmentError.message });
      continue;
    }

    const { error: updateError } = await supabase.from("orders").update({ status: "booked" }).eq("id", order.id);
    if (updateError) {
      results.push({ order_id: orderId, ok: false, error: updateError.message });
      continue;
    }

    await supabase.from("order_timeline").insert({
      order_id: order.id,
      event: "shipment_booked",
      detail: { courier, cn_number: booking.cnNumber, source: "bulk" },
      actor: `user:${check.auth.user.id}`,
    });

    await enqueueAutomationTrigger({ trigger: "shipment.booked", entityId: order.id });

    results.push({ order_id: orderId, ok: true, cn_number: booking.cnNumber });
  }

  return NextResponse.json({ results });
}
