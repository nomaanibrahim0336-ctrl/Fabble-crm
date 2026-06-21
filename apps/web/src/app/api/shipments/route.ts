import { NextResponse } from "next/server";
import { COURIERS, SHIPMENT_STATUSES, type Courier, type ShipmentStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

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
 * POST /api/shipments — manually record a shipment against an order (e.g. an
 * offline courier booking entered after the fact). Most shipments are
 * created via `/api/orders/:id/book-courier`; this covers the manual path.
 *
 * Body: `{ order_ref: string, courier: Courier, cn_number?, cod_amount?, status?, weight_grams?, pieces? }`.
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
  const codAmount = body?.cod_amount;
  if (codAmount !== undefined && codAmount !== null && (typeof codAmount !== "number" || !Number.isFinite(codAmount) || codAmount < 0)) {
    return apiError(400, "INVALID_BODY", "'cod_amount' must be a non-negative number.");
  }
  const weightGrams = body?.weight_grams;
  if (weightGrams !== undefined && weightGrams !== null && (typeof weightGrams !== "number" || !Number.isFinite(weightGrams) || weightGrams <= 0)) {
    return apiError(400, "INVALID_BODY", "'weight_grams' must be a positive number.");
  }
  const pieces = typeof body?.pieces === "number" && Number.isInteger(body.pieces) && body.pieces > 0 ? body.pieces : 1;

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

  const supabase = createClient();
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, order_number")
    .eq(UUID_RE.test(orderRef) ? "id" : "order_number", orderRef)
    .maybeSingle();
  if (orderError) return apiError(500, "DB_ERROR", orderError.message);
  if (!order) return apiError(404, "NOT_FOUND", "No order matches that order number or id.");

  const { data: shipment, error: insertError } = await supabase
    .from("shipments")
    .insert({
      order_id: order.id,
      courier: body!.courier,
      cn_number: typeof body?.cn_number === "string" && body.cn_number.trim() ? body.cn_number.trim() : null,
      cod_amount: codAmount ?? null,
      weight_grams: weightGrams ?? null,
      pieces,
      status: status ?? null,
      status_raw: status ? String(status) : null,
      ...stringFields,
    })
    .select("*")
    .single();
  if (insertError) return apiError(500, "DB_ERROR", insertError.message);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "shipment_added",
    detail: { courier: body!.courier, cn_number: shipment.cn_number },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ shipment }, { status: 201 });
}
