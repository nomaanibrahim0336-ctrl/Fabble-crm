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
      "id, order_id, courier, cn_number, label_url, cod_amount, status, status_raw, delivered_at, returned_at, cod_settled, cod_settled_at, last_polled_at, created_at, orders(order_number, shipping_name, shipping_city)",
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
