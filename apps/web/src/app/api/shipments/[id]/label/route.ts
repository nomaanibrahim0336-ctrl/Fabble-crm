import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient, getConnectedPostExClient } from "@fabble/couriers";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * GET /api/shipments/:id/label — courier-agnostic airway bill / shipping slip
 * (the flyer sticker). Leopards uses stored `label_url`, recovering via
 * getPaymentDetails when missing. PostEx streams get-invoice on demand.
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
          "Content-Disposition": `inline; filename="postex-airway-bill-${shipment.cn_number}.pdf"`,
        },
      });
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load PostEx airway bill.");
    }
  }

  if (shipment.courier === "leopards" && shipment.cn_number) {
    const leopards = await getConnectedLeopardsClient(supabase);
    if (!leopards) {
      return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
    }
    try {
      const payments = await leopards.getPaymentDetails([shipment.cn_number]);
      const slip = payments.find((p) => p.cnNumber === shipment.cn_number)?.slipLink ?? payments[0]?.slipLink ?? null;
      if (!slip) {
        return apiError(404, "NO_LABEL", "No airway bill is available for this Leopards shipment yet.");
      }
      await supabase.from("shipments").update({ label_url: slip }).eq("id", shipment.id);
      return NextResponse.redirect(slip);
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to recover Leopards airway bill.");
    }
  }

  return apiError(404, "NO_LABEL", "No airway bill is available for this shipment yet.");
}
