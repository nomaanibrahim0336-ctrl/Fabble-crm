import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * GET /api/shipments/:id/label — courier-agnostic "print label" endpoint.
 *
 * Leopards' `bookPacket` returns a persistent, publicly fetchable
 * `label_url` at booking time, so that case just redirects to it. PostEx's
 * Order Creation API carries no such URL — its label is a PDF fetched on
 * demand from the token-authenticated Airway Bill API — so that case
 * downloads and streams the PDF through this server instead of exposing a
 * PostEx URL the browser could never fetch directly (it has no `token`
 * header). Both cases converge on the same URL for the "Print label" link
 * regardless of which courier booked the shipment.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: shipment, error: loadError } = await supabase
    .from("shipments")
    .select("id, courier, cn_number, label_url")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!shipment) return apiError(404, "NOT_FOUND", "Shipment not found.");

  if (shipment.label_url) {
    return NextResponse.redirect(shipment.label_url);
  }

  if (shipment.courier === "postex" && shipment.cn_number) {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) {
      return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
    }
    try {
      const pdf = await postex.getAirwayBillPdf([shipment.cn_number]);
      return new Response(pdf, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="postex-label-${shipment.cn_number}.pdf"`,
        },
      });
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load PostEx label.");
    }
  }

  return apiError(404, "NO_LABEL", "No label is available for this shipment yet.");
}
