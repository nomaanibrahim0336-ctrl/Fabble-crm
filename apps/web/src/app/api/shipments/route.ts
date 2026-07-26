import { NextResponse } from "next/server";
import {
  canTransitionOrderStatus,
  COURIERS,
  SHIPMENT_STATUSES,
  validateCodAmount,
  validatePieces,
  validateWeightGrams,
  type Courier,
  type ShipmentStatus,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import {
  bookCourierShipment,
  CourierUnavailableError,
  UnknownCityError,
  type BookableCourier,
  type CourierBookingResult,
} from "@fabble/couriers";
import { createClient } from "@/lib/supabase/server";

const BOOKABLE_COURIERS: BookableCourier[] = ["leopards", "postex", "tcs", "trax"];

export const dynamic = "force-dynamic";

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;

/**
 * GET /api/shipments — list shipments for the Courier module (spec 6.7).
 *
 * Query params: `status`, `courier`, `exception` ("1" filters to
 * failed_attempt/return_initiated or >5 days in transit), `cod_unsettled`
 * ("1" filters to delivered & cod_settled=false), `page`, `pageSize`.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const statusParam = url.searchParams.get("status");
  const status = SHIPMENT_STATUSES.includes(statusParam as ShipmentStatus)
    ? (statusParam as ShipmentStatus)
    : undefined;
  const courierParam = url.searchParams.get("courier");
  const courier = COURIERS.includes(courierParam as Courier) ? (courierParam as Courier) : undefined;
  const exception = url.searchParams.get("exception") === "1";
  const codUnsettled = url.searchParams.get("cod_unsettled") === "1";

  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(url.searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE)) || DEFAULT_PAGE_SIZE),
  );

  const supabase = createClient();
  let query = supabase
    .from("shipments")
    .select(
      "id, order_id, courier, cn_number, label_url, cod_amount, weight_grams, status, status_raw, delivered_at, returned_at, cod_settled, cod_settled_at, last_polled_at, created_at, customer_address, customer_phone, customer_city, shipper_name, shipper_phone, shipper_address, shipper_city, orders(order_number, shipping_name, shipping_city)",
      { count: "exact" },
    )
    .order("created_at", { ascending: false });

  if (status) query = query.eq("status", status);
  if (courier) query = query.eq("courier", courier);
  if (codUnsettled) query = query.eq("status", "delivered").eq("cod_settled", false);
  if (exception) {
    const cutoff = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    query = query.or(
      `status.eq.failed_attempt,status.eq.return_initiated,and(status.in.(booked,picked,in_transit,out_for_delivery),created_at.lt.${cutoff})`,
    );
  }

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const { data, count, error } = await query.range(from, to);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ shipments: data ?? [], total: count ?? 0, page, pageSize });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/shipments — create a shipment for an order from the Courier
 * module's "Add shipment" dialog. This is the manual path to push a booking
 * to the courier's portal when it wasn't booked through the normal
 * packed→booked order flow (e.g. the order's own shipping address is
 * incomplete, or the booking needs different consignee details).
 *
 * If no `cn_number` is supplied and the courier is one we can book live
 * (Leopards/PostEx/TCS/Trax), this calls the courier's booking API using the
 * entered customer fields (falling back to the order's shipping_* columns)
 * and stores the CN number / label URL it returns. If `cn_number` is
 * supplied, the shipment is recorded as-is without calling the courier (e.g.
 * a booking already made outside the CRM).
 *
 * Body: `{ order_ref, courier, cn_number?, cod_amount?, status?, weight_grams?, pieces?, customer_address?, customer_phone?, customer_city?, shipper_name?, shipper_phone?, shipper_address?, shipper_city? }`.
 * `order_ref` may be an order id (uuid) or an order number.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const orderRef = typeof body?.order_ref === "string" ? body.order_ref.trim() : "";
  if (!orderRef) return apiError(400, "INVALID_BODY", "'order_ref' (order number or id) is required.");
  if (!COURIERS.includes(body?.courier as Courier)) return apiError(400, "INVALID_BODY", "Invalid courier.");

  const status = body?.status;
  if (status !== undefined && status !== null && !SHIPMENT_STATUSES.includes(status as ShipmentStatus)) {
    return apiError(400, "INVALID_BODY", "Invalid status.");
  }
  const codAmountError = validateCodAmount(body?.cod_amount);
  if (codAmountError) return apiError(400, "INVALID_BODY", codAmountError);
  const codAmount: number | undefined = typeof body?.cod_amount === "number" ? body.cod_amount : undefined;

  const weightError = validateWeightGrams(body?.weight_grams);
  if (weightError) return apiError(400, "INVALID_BODY", weightError);
  const weightGrams: number | undefined = typeof body?.weight_grams === "number" ? body.weight_grams : undefined;

  const piecesError = validatePieces(body?.pieces);
  if (piecesError) return apiError(400, "INVALID_BODY", piecesError);
  const pieces: number = typeof body?.pieces === "number" ? body.pieces : 1;

  const stringFields: Record<string, string | null> = {};
  for (const field of [
    "customer_address",
    "customer_phone",
    "customer_city",
    "shipper_name",
    "shipper_phone",
    "shipper_address",
    "shipper_city",
  ] as const) {
    const value = body?.[field];
    if (value !== undefined && value !== null && typeof value !== "string") {
      return apiError(400, "INVALID_BODY", `'${field}' must be a string.`);
    }
    stringFields[field] = typeof value === "string" && value.trim() ? value.trim() : null;
  }

  const courier = body!.courier as Courier;
  const manualCnNumber = typeof body?.cn_number === "string" && body.cn_number.trim() ? body.cn_number.trim() : null;

  const supabase = createClient();
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, order_number, status, total, shipping_name, shipping_phone, shipping_address, shipping_city")
    .eq(UUID_RE.test(orderRef) ? "id" : "order_number", orderRef)
    .maybeSingle();
  if (orderError) return apiError(500, "DB_ERROR", orderError.message);
  if (!order) return apiError(404, "NOT_FOUND", "No order matches that order number or id.");

  let cnNumber = manualCnNumber;
  let labelUrl: string | null = null;
  let finalStatus = status ?? null;
  let finalCodAmount = codAmount ?? null;
  let timelineEvent = "shipment_added";

  if (!manualCnNumber && BOOKABLE_COURIERS.includes(courier as BookableCourier)) {
    const consigneeName = order.shipping_name;
    const consigneePhone = stringFields.customer_phone || order.shipping_phone;
    const consigneeAddress = stringFields.customer_address || order.shipping_address;
    const shippingCity = stringFields.customer_city || order.shipping_city;
    if (!consigneeName || !consigneePhone || !consigneeAddress || !shippingCity) {
      return apiError(
        400,
        "INCOMPLETE_SHIPPING",
        "Customer name, contact, address and city are required to book with the courier (fill in the customer fields, or complete the order's shipping address).",
      );
    }
    if (!weightGrams) {
      return apiError(400, "INVALID_BODY", "'weight_grams' is required to book with the courier.");
    }

    let booking: CourierBookingResult;
    try {
      booking = await bookCourierShipment(supabase, courier as BookableCourier, {
        consigneeName,
        consigneePhone,
        consigneeAddress,
        shippingCity,
        codAmount: finalCodAmount ?? Number(order.total ?? 0),
        weightGrams,
        pieces,
        orderRef: order.order_number ?? order.id,
      });
    } catch (err) {
      if (err instanceof CourierUnavailableError) return apiError(503, "COURIER_UNAVAILABLE", err.message);
      if (err instanceof UnknownCityError) return apiError(400, "UNKNOWN_CITY", err.message);
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Courier booking failed.");
    }

    cnNumber = booking.cnNumber;
    labelUrl = booking.labelUrl;
    finalStatus = "booked";
    finalCodAmount = finalCodAmount ?? Number(order.total ?? 0);
    timelineEvent = "shipment_booked";
  }

  const { data: shipment, error: insertError } = await supabase
    .from("shipments")
    .insert({
      order_id: order.id,
      courier,
      cn_number: cnNumber,
      label_url: labelUrl,
      cod_amount: finalCodAmount,
      weight_grams: weightGrams ?? null,
      pieces,
      status: finalStatus,
      status_raw: finalStatus ? String(finalStatus) : null,
      ...stringFields,
    })
    .select("*")
    .single();
  if (insertError) return apiError(500, "DB_ERROR", insertError.message);

  if (timelineEvent === "shipment_booked" && canTransitionOrderStatus(order.status, "booked")) {
    await supabase.from("orders").update({ status: "booked" }).eq("id", order.id);
  }

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: timelineEvent,
    detail: { courier, cn_number: shipment.cn_number },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ shipment }, { status: 201 });
}
