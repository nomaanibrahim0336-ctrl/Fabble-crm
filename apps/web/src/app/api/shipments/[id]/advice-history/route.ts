import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * GET /api/shipments/:id/advice-history — PostEx's `get-shipper-advice`:
 * the history of shipper-advice remarks already submitted for a CN.
 * Distinct from `/api/courier/advice`, which submits a NEW instruction —
 * this is a read-only view of past ones. Leopards has no equivalent
 * "history" endpoint (its Activity Log already covers this for Leopards
 * shipments — see `/api/shipments/:id/activity`).
 */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: shipment, error: loadError } = await supabase
    .from("shipments")
    .select("id, courier, cn_number")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!shipment) return apiError(404, "NOT_FOUND", "Shipment not found.");
  if (!shipment.cn_number) return apiError(400, "NO_CN", "Shipment has no tracking number.");
  if (shipment.courier !== "postex") {
    return apiError(501, "NOT_IMPLEMENTED", `Advice history for '${shipment.courier}' is not available (see its Activity Log instead).`);
  }

  const postex = await getConnectedPostExClient(supabase);
  if (!postex) {
    return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const entries = await postex.getShipperAdvice(shipment.cn_number);
    return NextResponse.json({ entries });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load advice history.");
  }
}
