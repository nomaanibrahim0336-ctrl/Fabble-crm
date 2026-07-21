import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * GET /api/shipments/:id/verify — cross-checks our local shipment record
 * against Leopards' own record for the same order, via `getShipmentDetailsByOrderID`
 * (looked up by the order number we sent as `booked_packet_order_id` at
 * booking time). A reconciliation tool: if Leopards has no record, or a
 * different CN than ours, the two systems have drifted — the same class of
 * issue the orphaned-CN incident this session diagnosed manually via direct
 * SQL. Leopards-only; PostEx has no equivalent lookup-by-our-order-id
 * endpoint (its "Sync now" bulk refresh is the closest equivalent).
 */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: shipment, error: loadError } = await supabase
    .from("shipments")
    .select("id, courier, cn_number, order_id, orders(order_number)")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!shipment) return apiError(404, "NOT_FOUND", "Shipment not found.");
  if (shipment.courier !== "leopards") {
    return apiError(501, "NOT_IMPLEMENTED", `Verifying a '${shipment.courier}' shipment against the courier is not available.`);
  }

  const order = Array.isArray(shipment.orders) ? shipment.orders[0] : shipment.orders;
  const orderRef = order?.order_number ?? shipment.order_id;

  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const records = await leopards.getShipmentDetailsByOrderId([orderRef]);
    return NextResponse.json({ record: records[0] ?? null, our_cn_number: shipment.cn_number });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to verify against Leopards.");
  }
}
