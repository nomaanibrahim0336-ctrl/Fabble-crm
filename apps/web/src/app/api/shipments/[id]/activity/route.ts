import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/** GET /api/shipments/:id/activity — full courier-side activity/audit trail for a shipment's CN. */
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
  if (!shipment.cn_number) return apiError(400, "NO_CN", "Shipment has no consignment number.");
  if (shipment.courier !== "leopards") {
    return apiError(501, "NOT_IMPLEMENTED", `Activity log for '${shipment.courier}' is not yet implemented.`);
  }

  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const entries = await leopards.getActivityLog({ cnNumber: shipment.cn_number });
    return NextResponse.json({ entries });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load activity log.");
  }
}
