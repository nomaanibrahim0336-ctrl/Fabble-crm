import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_CN_NUMBERS = 200;

/**
 * POST /api/courier/loadsheet — bundles a batch of CNs into a Leopards load
 * sheet (the manifest handed to the courier's pickup rider) and returns its
 * ID; fetch the printable PDF from `/api/courier/loadsheet/:id`.
 * Body: `{ cn_numbers: string[], courier_name?: string, courier_code?: string }`.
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
    return NextResponse.json({ load_sheet_id: loadSheetId });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to generate load sheet.");
  }
}
