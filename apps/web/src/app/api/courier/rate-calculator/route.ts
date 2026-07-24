import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/rate-calculator — quotes Leopards freight charges for a
 * hypothetical shipment, without booking it. Query params: `weight_grams`,
 * `shipment_type` (Leopards shipment type ID, defaults to '1' / overland),
 * `origin_city`, `destination_city` (Leopards city IDs), `cod_amount`.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const weightGrams = Number(url.searchParams.get("weight_grams"));
  const originCityId = url.searchParams.get("origin_city");
  const destinationCityId = url.searchParams.get("destination_city");
  const shipmentTypeId = url.searchParams.get("shipment_type") ?? "1";
  const codAmount = Number(url.searchParams.get("cod_amount") ?? "0");

  if (!Number.isFinite(weightGrams) || weightGrams <= 0 || !originCityId || !destinationCityId) {
    return apiError(
      400,
      "INVALID_QUERY",
      "'weight_grams' (positive number), 'origin_city' and 'destination_city' are required.",
    );
  }
  if (!Number.isFinite(codAmount) || codAmount < 0) {
    return apiError(400, "INVALID_QUERY", "'cod_amount' must be a non-negative number.");
  }

  const supabase = createClient();
  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const tariff = await leopards.getTariffDetails({
      weightGrams,
      shipmentTypeId,
      originCityId,
      destinationCityId,
      codAmount: Number.isFinite(codAmount) ? codAmount : 0,
    });
    return NextResponse.json({ tariff });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load tariff.");
  }
}
