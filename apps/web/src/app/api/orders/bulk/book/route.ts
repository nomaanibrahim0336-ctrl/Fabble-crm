import { NextResponse } from "next/server";
import { canTransitionOrderStatus, codCollectAmount } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { bookCourierShipment, getConnectedLeopardsClient, type BookableCourier } from "@fabble/couriers";
import { insertAuditLog } from "@/lib/integrations";
import { clearLeopardsBookingError, recordLeopardsBookingFailure } from "@/lib/couriers/leopards-booking-health";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { enqueueCourierSyncOnActivity } from "@/lib/sync-always-live";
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
  const postexCityName = typeof body?.postex_city_name === "string" ? body.postex_city_name.trim() : undefined;
  const requestedOrderType = body?.postex_order_type;
  const postexOrderType =
    requestedOrderType === "Reverse" || requestedOrderType === "Replacement" ? requestedOrderType : undefined;

  const supabase = createClient();
  const actorId = check.auth.user.id;

  const { data: orders, error: loadError } = await supabase
    .from("orders")
    .select("id, order_number, status, total, payment_method, shipping_name, shipping_phone, shipping_address, shipping_city")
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

  // Claim each order atomically BEFORE any courier API call: booking is a
  // real, non-cancellable external side effect (a physical CN/label), so a
  // concurrent single-order book-courier request — or this same bulk action
  // double-submitted — must be closed out here, not after the call. Only
  // orders whose row we actually flip go on to the courier.
  const claimedOrders: ValidOrder[] = [];
  for (const order of validOrders) {
    const { data: claimed, error: claimError } = await supabase
      .from("orders")
      .update({ status: "booked" })
      .eq("id", order.id)
      .eq("status", order.status)
      .select("id")
      .maybeSingle();
    if (claimError) {
      results.push({ order_id: order.id, ok: false, error: claimError.message });
      continue;
    }
    if (!claimed) {
      results.push({ order_id: order.id, ok: false, error: "Order was already booked by another request." });
      continue;
    }
    claimedOrders.push(order);
  }

  const releaseClaim = async (order: ValidOrder): Promise<void> => {
    await supabase.from("orders").update({ status: order.status }).eq("id", order.id).eq("status", "booked");
  };

  const finalizeBooking = async (
    order: ValidOrder,
    booking: { cnNumber: string; labelUrl: string | null },
  ): Promise<void> => {
    const { error: shipmentError } = await supabase.from("shipments").insert({
      order_id: order.id,
      courier,
      cn_number: booking.cnNumber,
      label_url: booking.labelUrl,
      cod_amount: codCollectAmount(order),
      weight_grams: weightGrams,
      pieces,
      status: "booked",
      status_raw: "Booked",
    });
    if (shipmentError) {
      // The courier already created a real CN — do not release the claim
      // (that would let a retry book a second, duplicate shipment for the
      // same CN). `booking.cnNumber` only lives in this request's memory
      // until now, so without persisting it here it would be lost entirely
      // on any crash before the response is sent — worse for the Leopards
      // batch path above, where one API call can produce real CNs for many
      // orders in a single `bookings` array. The worker's booking-
      // reconciliation sweep reads this record back to self-heal the
      // missing shipments row.
      await insertAuditLog(supabase, {
        user_id: actorId,
        action: "courier.shipment_persist_failed",
        entity_type: "order",
        entity_id: order.id,
        after: {
          courier,
          order_number: order.order_number,
          cn_number: booking.cnNumber,
          label_url: booking.labelUrl,
          cod_amount: codCollectAmount(order),
          weight_grams: weightGrams,
          pieces,
          error: shipmentError.message,
          source: "bulk",
        },
      });
      results.push({ order_id: order.id, ok: false, error: shipmentError.message });
      return;
    }

    await supabase.from("order_timeline").insert({
      order_id: order.id,
      event: "shipment_booked",
      detail: { courier, cn_number: booking.cnNumber, source: "bulk" },
      actor: `user:${actorId}`,
    });

    await insertAuditLog(supabase, {
      user_id: actorId,
      action: "courier.booked",
      entity_type: "order",
      entity_id: order.id,
      after: { courier, order_number: order.order_number, cn_number: booking.cnNumber, cod_amount: codCollectAmount(order), source: "bulk" },
    });

    await enqueueAutomationTrigger({ trigger: "shipment.booked", entityId: order.id });

    if (courier === "leopards") {
      await clearLeopardsBookingError(supabase);
    }

    results.push({ order_id: order.id, ok: true, cn_number: booking.cnNumber });
  };

  /** Records a failed courier booking to the audit trail (surfaced in System Health). */
  const logBookFailure = async (order: ValidOrder, error: string): Promise<void> => {
    await insertAuditLog(supabase, {
      user_id: actorId,
      action: "courier.book_failed",
      entity_type: "order",
      entity_id: order.id,
      after: { courier, order_number: order.order_number, error, source: "bulk" },
    });
    if (courier === "leopards") {
      await recordLeopardsBookingFailure(supabase, error);
    }
  };

  // Leopards supports booking many packets in a single API call
  // (`batchBookPacketsv2`), which is far cheaper than one request per order
  // for large batches. Other couriers fall back to the per-order path below.
  if (courier === "leopards" && claimedOrders.length > 1) {
    const leopards = await getConnectedLeopardsClient(supabase);
    if (!leopards) {
      for (const order of claimedOrders) {
        await releaseClaim(order);
        results.push({
          order_id: order.id,
          ok: false,
          error: "Leopards is not connected. Connect it in Settings → Integrations.",
        });
      }
      return NextResponse.json({ results });
    }

    // Resolve each order's destination city AND that city's own valid
    // shipment-type list together (see `LeopardsClient.findDestinationCity`)
    // — a global/guessed shipment_type is what caused a real "Invalid
    // Shipment Type" booking error previously; each city has its own
    // allowed values.
    const allCities = await leopards.getCities();
    const explicitCity = destinationCityId ? allCities.find((c) => c.id === destinationCityId) : undefined;
    const cityCache = new Map<string, { id: string; shipmentType?: string } | null>();
    const batchable: { order: ValidOrder; destinationCityId: string; shipmentType?: string }[] = [];
    for (const order of claimedOrders) {
      if (destinationCityId) {
        batchable.push({ order, destinationCityId, shipmentType: explicitCity?.shipmentTypes[0] });
        continue;
      }
      const cityKey = order.shipping_city!.trim().toLowerCase();
      if (!cityCache.has(cityKey)) {
        const matched = await leopards.findDestinationCity(order.shipping_city!);
        cityCache.set(cityKey, matched ? { id: matched.id, shipmentType: matched.shipmentTypes[0] } : null);
      }
      const resolved = cityCache.get(cityKey);
      if (!resolved) {
        await releaseClaim(order);
        results.push({ order_id: order.id, ok: false, error: `Could not match shipping city '${order.shipping_city}' to a Leopards city.` });
        continue;
      }
      batchable.push({ order, destinationCityId: resolved.id, shipmentType: resolved.shipmentType });
    }

    if (batchable.length > 0) {
      try {
        const bookings = await leopards.batchBookPackets(
          batchable.map(({ order, destinationCityId, shipmentType }) => ({
            consigneeName: order.shipping_name!,
            consigneeAddress: order.shipping_address!,
            consigneePhone: order.shipping_phone!,
            destinationCityId,
            codAmount: codCollectAmount(order),
            weightGrams,
            pieces,
            orderRef: order.order_number ?? order.id,
            shipmentType,
          })),
        );
        const bookingByOrderRef = new Map(bookings.map((b) => [b.orderRef, b]));
        for (const { order } of batchable) {
          const booking = bookingByOrderRef.get(order.order_number ?? order.id);
          if (!booking?.cnNumber) {
            // No CN was created for this order — safe to release. Include
            // whatever Leopards did return (even if empty) rather than a
            // flat generic message, so a recurrence has real evidence.
            await releaseClaim(order);
            results.push({
              order_id: order.id,
              ok: false,
              error: `Leopards batch booking did not return a tracking number for this order. Response: ${JSON.stringify(booking ?? null)}`,
            });
            continue;
          }
          await finalizeBooking(order, booking);
        }
      } catch (err) {
        // The whole batch call failed — no CN was created for any order in
        // it, so every claim in this batch is safe to release.
        const message = err instanceof Error ? err.message : "Leopards batch booking failed.";
        for (const { order } of batchable) {
          await releaseClaim(order);
          await logBookFailure(order, message);
          results.push({ order_id: order.id, ok: false, error: message });
        }
      }
    }

    if (results.some((r) => r.ok)) {
      void enqueueCourierSyncOnActivity();
    }
    return NextResponse.json({ results });
  }

  for (const order of claimedOrders) {
    let booking;
    try {
      booking = await bookCourierShipment(supabase, courier, {
        consigneeName: order.shipping_name!,
        consigneePhone: order.shipping_phone!,
        consigneeAddress: order.shipping_address!,
        shippingCity: order.shipping_city!,
        codAmount: codCollectAmount(order),
        weightGrams,
        pieces,
        orderRef: order.order_number ?? order.id,
        destinationCityId,
        postexOrderType,
        postexCityName: postexCityName || undefined,
      });
    } catch (err) {
      await releaseClaim(order);
      const message = err instanceof Error ? err.message : "Courier booking failed.";
      await logBookFailure(order, message);
      results.push({ order_id: order.id, ok: false, error: message });
      continue;
    }

    await finalizeBooking(order, booking);
  }

  if (results.some((r) => r.ok)) {
    void enqueueCourierSyncOnActivity();
  }
  return NextResponse.json({ results });
}
