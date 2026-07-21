import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/order-types — the order types this PostEx account can
 * book (`GET /v1/get-order-types`: Normal/Reversed/Replacement), used to
 * populate the order-type picker in the "Book courier" dialog when PostEx
 * is selected. Leopards has no equivalent concept — it books a single
 * shipment type.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const postex = await getConnectedPostExClient(supabase);
  if (!postex) {
    return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const types = await postex.getOrderTypes();
    return NextResponse.json({ types });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load PostEx order types.");
  }
}
