import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient, getConnectedPostExClient } from "@fabble/couriers";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_CN_NUMBERS = 200;

/**
 * POST /api/courier/loadsheet — bundles a batch of CNs into a load sheet
 * (the manifest handed to the courier's pickup rider).
 *
 * Body: `{ cn_numbers: string[], courier?: "leopards" | "postex", courier_name?: string, courier_code?: string, pickup_address?: string }`.
 *
 * Leopards (default): returns `{ load_sheet_id }` JSON; fetch the printable
 * PDF from `/api/courier/loadsheet/:id`. PostEx's `generate-load-sheet`
 * returns the PDF body directly with no separate ID — that case responds
 * with `application/pdf` immediately instead of JSON.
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

  const supabase = createClient();

  if (body?.courier === "postex") {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) {
      return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
    }
    try {
      const pdf = await postex.generateLoadSheetPdf(
        cnNumbers as string[],
        typeof body?.pickup_address === "string" && body.pickup_address.trim() ? body.pickup_address.trim() : undefined,
      );
      await supabase
        .from("shipments")
        .update({ loadsheet_generated_at: new Date().toISOString() })
        .eq("courier", "postex")
        .in("cn_number", cnNumbers as string[]);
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

  try {
    const loadSheetId = await leopards.generateLoadSheet(
      cnNumbers as string[],
      typeof body?.courier_name === "string" ? body.courier_name : "self",
      typeof body?.courier_code === "string" ? body.courier_code : "self",
    );
    // Stamp every bundled shipment so "Find shipments by date range" (Load
    // Sheets tab) stops surfacing it in future searches — without this, a
    // CN that's already on a printed manifest kept reappearing every time
    // the same date range was searched again.
    await supabase
      .from("shipments")
      .update({ loadsheet_generated_at: new Date().toISOString() })
      .eq("courier", "leopards")
      .in("cn_number", cnNumbers as string[]);
    return NextResponse.json({ load_sheet_id: loadSheetId });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to generate load sheet.");
  }
}
