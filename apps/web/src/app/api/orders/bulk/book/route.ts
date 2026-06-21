import { NextResponse } from "next/server";
import { canTransitionOrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { bookCourierShipment, CourierUnavailableError, UnknownCityError, type BookableCourier } from "@/lib/couriers";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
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
 * than failing the whole batch. For Leopards batches of more than one
 * order, books all packets in a single `batchBookPacketsv2` call instead of
 * looping per-order.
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
  const destinationCityId = typeof body?.destination_city_id === "string" ? body.destination_city_id : undefined;

  const supabase = createClient();
  const actorId = check.auth.user.id;

  const { data: orders, error: loadError } = await supabase
    .from("orders")
    .select("id, order_number, status, total, shipping_name, shipping_phone, shipping_address, shipping_city")
    .in("id", orderIds as string[]);
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);

  const orderById = new Map((orders ?? []).map((o) => [o.id, o]));
  const results: BulkResult[] = [];

  type ValidOrder = NonNullable<ReturnType<typeof orderById.get>>;
  const validOrders: ValidOrder[] = [];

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
    validOrders.push(order);
  }

  async function finalizeBooking(
    order: ValidOrder,
    booking: { cnNumber: string; labelUrl: string | null },
  ): Promise<void> {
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
      results.push({ order_id: order.id, ok: false, error: shipmentError.message });
      return;
    }

    const { error: updateError } = await supabase.from("orders").update({ status: "booked" }).eq("id", order.id);
    if (updateError) {
      results.push({ order_id: order.id, ok: false, error: updateError.message });
      return;
    }

    await supabase.from("order_timeline").insert({
      order_id: order.id,
      event: "shipment_booked",
      detail: { courier, cn_number: booking.cnNumber, source: "bulk" },
      actor: `user:${actorId}`,
    });

    await enqueueAutomationTrigger({ trigger: "shipment.booked", entityId: order.id });

    results.push({ order_id: order.id, ok: true, cn_number: booking.cnNumber });
  }

  // Leopards supports booking many packets in a single API call
  // (`batchBookPacketsv2`), which is far cheaper than one request per order
  // for large batches. Other couriers fall back to the per-order path below.
  if (courier === "leopards" && validOrders.length > 1) {
    const leopards = await getConnectedLeopardsClient(supabase);
    if (!leopards) {
      for (const order of validOrders) {
        results.push({
          order_id: order.id,
          ok: false,
          error: "Leopards is not connected. Connect it in Settings → Integrations.",
        });
      }
      return NextResponse.json({ results });
    }

    const cityIdCache = new Map<string, string | null>();
    const batchable: { order: ValidOrder; destinationCityId: string }[] = [];
    for (const order of validOrders) {
      if (destinationCityId) {
        batchable.push({ order, destinationCityId });
        continue;
      }
      const cityKey = order.shipping_city!.trim().toLowerCase();
      if (!cityIdCache.has(cityKey)) {
        cityIdCache.set(cityKey, await leopards.findCityId(order.shipping_city!));
      }
      const cityId = cityIdCache.get(cityKey);
      if (!cityId) {
        results.push({ order_id: order.id, ok: false, error: `Could not match shipping city '${order.shipping_city}' to a Leopards city.` });
        continue;
      }
      batchable.push({ order, destinationCityId: cityId });
    }

    if (batchable.length > 0) {
      try {
        const bookings = await leopards.batchBookPackets(
          batchable.map(({ order, destinationCityId }) => ({
            consigneeName: order.shipping_name!,
            consigneeAddress: order.shipping_address!,
            consigneePhone: order.shipping_phone!,
            destinationCityId,
            codAmount: Number(order.total ?? 0),
            weightGrams,
            pieces,
            orderRef: order.order_number ?? order.id,
          })),
        );
        const bookingByOrderRef = new Map(bookings.map((b) => [b.orderRef, b]));
        for (const { order } of batchable) {
          const booking = bookingByOrderRef.get(order.order_number ?? order.id);
          if (!booking?.cnNumber) {
            results.push({ order_id: order.id, ok: false, error: "Leopards batch booking did not return a tracking number for this order." });
            continue;
          }
          await finalizeBooking(order, booking);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Leopards batch booking failed.";
        for (const { order } of batchable) {
          results.push({ order_id: order.id, ok: false, error: message });
        }
      }
    }

    return NextResponse.json({ results });
  }

  for (const order of validOrders) {
    let booking;
    try {
      booking = await bookCourierShipment(supabase, courier, {
        consigneeName: order.shipping_name!,
        consigneePhone: order.shipping_phone!,
        consigneeAddress: order.shipping_address!,
        shippingCity: order.shipping_city!,
        codAmount: Number(order.total ?? 0),
        weightGrams,
        pieces,
        orderRef: order.order_number ?? order.id,
        destinationCityId,
      });
    } catch (err) {
      if (err instanceof CourierUnavailableError || err instanceof UnknownCityError) {
        results.push({ order_id: order.id, ok: false, error: err.message });
        continue;
      }
      results.push({ order_id: order.id, ok: false, error: err instanceof Error ? err.message : "Courier booking failed." });
      continue;
    }

    await finalizeBooking(order, booking);
  }

  return NextResponse.json({ results });
}
