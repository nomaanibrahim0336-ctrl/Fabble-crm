import { ORDER_CHANNELS, ORDER_STATUSES, type OrderChannel, type OrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { applyOrderFilters } from "@/lib/query-filters";
import { createClient } from "@/lib/supabase/server";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/**
 * GET /api/orders/export — export the orders list as `.xlsx` (spec 11,
 * Phase 4). Accepts the same `status`/`channel`/`q` filters as
 * `GET /api/orders` but returns every matching row (no pagination).
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const channel = url.searchParams.get("channel");
  const q = url.searchParams.get("q")?.trim();

  if (status && !ORDER_STATUSES.includes(status as OrderStatus)) {
    return apiError(400, "INVALID_STATUS", `Unknown order status: ${status}`);
  }
  if (channel && !ORDER_CHANNELS.includes(channel as OrderChannel)) {
    return apiError(400, "INVALID_CHANNEL", `Unknown order channel: ${channel}`);
  }

  const supabase = createClient();
  let query = supabase
    .from("orders")
    .select(
      "order_number, status, channel, payment_method, payment_status, total, shipping_name, shipping_phone, shipping_city, created_at",
    )
    .order("created_at", { ascending: false });

  query = applyOrderFilters(query, { status, channel, q });

  const { data, error } = await query;
  if (error) return apiError(500, "DB_ERROR", error.message);

  const buffer = await buildXlsx("Orders", [
    { header: "Order #", key: "order_number", width: 16 },
    { header: "Status", key: "status", width: 14 },
    { header: "Channel", key: "channel", width: 14 },
    { header: "Payment method", key: "payment_method", width: 16 },
    { header: "Payment status", key: "payment_status", width: 16 },
    { header: "Total", key: "total", width: 12 },
    { header: "Customer", key: "shipping_name", width: 20 },
    { header: "Phone", key: "shipping_phone", width: 16 },
    { header: "City", key: "shipping_city", width: 16 },
    { header: "Created at", key: "created_at", width: 22 },
  ], data ?? []);

  return new Response(new Uint8Array(buffer), { headers: xlsxHeaders("orders.xlsx") });
}
