import {
  courierTrackingUrl,
  formatPhoneLocalPK,
  ORDER_CHANNELS,
  ORDER_STATUSES,
  SHIPMENT_STATUS_LABELS,
  type Courier,
  type OrderChannel,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { applyOrderFilters } from "@/lib/query-filters";
import { createClient } from "@/lib/supabase/server";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";

interface ShipmentEmbed {
  courier: Courier;
  cn_number: string | null;
  status: ShipmentStatus | null;
  created_at: string;
}

export const dynamic = "force-dynamic";

/** Hard ceiling on exported rows — see MAX_EXPORT_ROWS's doc comment on the customers export for why this exists. */
const MAX_EXPORT_ROWS = 10_000;

/**
 * GET /api/orders/export — export the orders list as `.xlsx` (spec 11,
 * Phase 4). Accepts the same `status`/`channel`/`q` filters as
 * `GET /api/orders` but returns every matching row up to
 * {@link MAX_EXPORT_ROWS} (previously fully unbounded).
 */
export async function GET(request: Request) {
  const check = await requireRole("data.export");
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
      "order_number, status, channel, payment_method, payment_status, total, shipping_name, shipping_phone, shipping_city, created_at, shipments(courier, cn_number, status, created_at)",
    )
    // The list route (GET /api/orders) filters out soft-deleted orders;
    // this export previously didn't, so a deleted order could still leak
    // into a downstream export/report.
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(MAX_EXPORT_ROWS);

  query = applyOrderFilters(query, { status, channel, q });

  const { data, error } = await query;
  if (error) return apiError(500, "DB_ERROR", error.message);

  const rows = (data ?? []).map((order) => {
    // An order can have more than one shipment (e.g. a re-book) — take the
    // most recent, which is the CN/status currently in force.
    const shipments = ((order.shipments ?? []) as ShipmentEmbed[])
      .slice()
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    const latest = shipments[0];
    const trackingUrl = latest ? courierTrackingUrl(latest.courier, latest.cn_number) : null;
    return {
      order_number: order.order_number,
      status: order.status,
      channel: order.channel,
      payment_method: order.payment_method,
      payment_status: order.payment_status,
      total: order.total,
      shipping_name: order.shipping_name,
      shipping_phone: formatPhoneLocalPK(order.shipping_phone) ?? order.shipping_phone,
      shipping_city: order.shipping_city,
      courier: latest?.courier ?? "",
      cn_number: latest?.cn_number ?? "",
      shipment_status: latest?.status ? SHIPMENT_STATUS_LABELS[latest.status] : "",
      tracking_url: trackingUrl ?? "",
      created_at: order.created_at,
    };
  });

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
    { header: "Courier", key: "courier", width: 12 },
    { header: "CN #", key: "cn_number", width: 18 },
    { header: "Shipment status", key: "shipment_status", width: 16 },
    { header: "Tracking URL", key: "tracking_url", width: 40 },
    { header: "Created at", key: "created_at", width: 22 },
  ], rows);

  return new Response(new Uint8Array(buffer), { headers: xlsxHeaders("orders.xlsx") });
}
