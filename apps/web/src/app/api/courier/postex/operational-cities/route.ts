import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@fabble/couriers";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/postex/operational-cities — PostEx delivery-serviceable
 * cities for the book-courier city picker. Leopards uses `/api/courier/cities`
 * instead; this route is PostEx-only and does not call Leopards.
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
    const cities = await postex.getOperationalCities("Delivery");
    return NextResponse.json({
      cities: cities.map((c) => ({
        name: c.name,
        isPickupCity: c.isPickupCity,
        isDeliveryCity: c.isDeliveryCity,
      })),
    });
  } catch (err) {
    return apiError(
      502,
      "COURIER_ERROR",
      err instanceof Error ? err.message : "Failed to load PostEx operational cities.",
    );
  }
}
