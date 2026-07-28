import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient, getConnectedPostExClient } from "@fabble/couriers";
import { sumCodForCnNumbers, type DocumentsCourier } from "@/lib/courier-documents";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_CN_NUMBERS = 200;

/**
 * POST /api/courier/loadsheet — document #2: batch pickup performa / load
 * sheet (manifest + COD summary for the rider). Document #1 (airway bills
 * behind the flyer) is POST /api/courier/airway-bills.
 *
 * Body: `{ cn_numbers: string[], courier?: "leopards" | "postex", courier_name?: string, courier_code?: string, pickup_address?: string }`.
 *
 * Leopards: returns `{ load_sheet_id, history_id }`; PDF via GET /api/courier/loadsheet/:id.
 * PostEx: returns the PDF immediately and records history without an external id.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const cnNumbers = body?.cn_numbers;
  if (!Array.isArray(cnNumbers) || cnNumbers.length === 0 || !cnNumbers.every((cn) => typeof cn === "string")) {
    return apiError(400, "INVALID_BODY", "'cn_numbers' must be a non-empty array of strings.");
  }
  if (cnNumbers.length > MAX_CN_NUMBERS) {
    return apiError(400, "TOO_MANY_CN", `A load sheet can include at most ${MAX_CN_NUMBERS} consignments.`);
  }

  const courier: DocumentsCourier = body?.courier === "postex" ? "postex" : "leopards";
  const cleaned = [...new Set((cnNumbers as string[]).map((cn) => cn.trim()).filter(Boolean))];
  const supabase = createClient();
  const totalCod = await sumCodForCnNumbers(supabase, courier, cleaned);
  const profileId = check.auth.profile.id;

  if (courier === "postex") {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) {
      return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
    }
    try {
      const pickup =
        typeof body?.pickup_address === "string" && body.pickup_address.trim() ? body.pickup_address.trim() : undefined;
      const pdf = await postex.generateLoadSheetPdf(cleaned, pickup);
      await supabase
        .from("shipments")
        .update({ loadsheet_generated_at: new Date().toISOString() })
        .eq("courier", "postex")
        .in("cn_number", cleaned);
      await supabase.from("courier_load_sheets").insert({
        courier: "postex",
        external_id: null,
        cn_numbers: cleaned,
        shipment_count: cleaned.length,
        total_cod: totalCod,
        pickup_address: pickup ?? null,
        created_by: profileId,
      });
      return new Response(pdf, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": 'attachment; filename="postex-loadsheet.pdf"',
        },
      });
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to generate PostEx load sheet.");
    }
  }

  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  const riderName = typeof body?.courier_name === "string" ? body.courier_name.trim() : "";
  const riderCode = typeof body?.courier_code === "string" ? body.courier_code.trim() : "";
  if (!riderName || !riderCode) {
    return apiError(400, "INVALID_BODY", "Leopards requires courier_name and courier_code (pickup rider).");
  }

  try {
    const loadSheetId = await leopards.generateLoadSheet(cleaned, riderName, riderCode);
    await supabase
      .from("shipments")
      .update({ loadsheet_generated_at: new Date().toISOString() })
      .eq("courier", "leopards")
      .in("cn_number", cleaned);
    const { data: history } = await supabase
      .from("courier_load_sheets")
      .insert({
        courier: "leopards",
        external_id: loadSheetId,
        cn_numbers: cleaned,
        shipment_count: cleaned.length,
        total_cod: totalCod,
        rider_name: riderName,
        rider_code: riderCode,
        created_by: profileId,
      })
      .select("id")
      .maybeSingle();
    return NextResponse.json({ load_sheet_id: loadSheetId, history_id: history?.id ?? null });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to generate load sheet.");
  }
}
