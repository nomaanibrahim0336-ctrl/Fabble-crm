import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@fabble/couriers";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/postex/booking-pickup — the warehouse address code PostEx
 * will use for booking and load sheets (from Integrations + merchant list).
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
    const addressCode = await postex.getBookingPickupAddressCode();
    const addresses = await postex.getPickupAddresses();
    const match = addresses.find((a) => a.addressCode.trim().toLowerCase() === addressCode.toLowerCase());
    return NextResponse.json({
      addressCode,
      cityName: match?.cityName ?? null,
      address: match?.address ?? null,
      contactPersonName: match?.contactPersonName ?? null,
    });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to resolve PostEx pickup address.");
  }
}
