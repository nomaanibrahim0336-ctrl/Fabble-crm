import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@fabble/couriers";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * GET /api/shipments/:id/payment-status — PostEx COD settlement details
 * for one shipment (`payment-status/{trackingNumber}`). Leopards settlement
 * is covered via Courier → Billing CN lookup instead.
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
    return apiError(
      501,
      "NOT_IMPLEMENTED",
      `Payment status lookup for '${shipment.courier}' is not available here — use Courier → Billing for Leopards.`,
    );
  }

  const postex = await getConnectedPostExClient(supabase);
  if (!postex) {
    return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const payment = await postex.getPaymentStatus(shipment.cn_number);
    return NextResponse.json({ payment });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load PostEx payment status.");
  }
}
