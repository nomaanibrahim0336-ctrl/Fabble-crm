import { NextResponse } from "next/server";
import { ORDER_CHANNELS, ORDER_STATUSES, type OrderChannel, type OrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/**
 * GET /api/orders — list orders with filters (spec 6.2 / 8).
 *
 * Query params: `status`, `channel`, `q` (search order number, shipping
 * name/phone), `page` (1-based), `pageSize`.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const channel = url.searchParams.get("channel");
  const q = url.searchParams.get("q")?.trim();
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(url.searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE)) || DEFAULT_PAGE_SIZE),
  );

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
      "id, order_number, status, channel, payment_method, payment_status, total, shipping_name, shipping_phone, shipping_city, created_at",
      { count: "exact" },
    )
    .order("created_at", { ascending: false });

  if (status) query = query.eq("status", status);
  if (channel) query = query.eq("channel", channel);
  if (q) {
    const escaped = q.replace(/[%,]/g, "");
    query = query.or(
      `order_number.ilike.%${escaped}%,shipping_name.ilike.%${escaped}%,shipping_phone.ilike.%${escaped}%`,
    );
  }

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  query = query.range(from, to);

  const { data, error, count } = await query;
  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  return NextResponse.json({
    orders: data ?? [],
    total: count ?? 0,
    page,
    pageSize,
  });
}
