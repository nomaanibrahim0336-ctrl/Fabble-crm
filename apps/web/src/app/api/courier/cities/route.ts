import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** GET /api/courier/cities — Leopards' city list (id + name), used to populate the rate calculator's city pickers. */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  const debug = new URL(request.url).searchParams.get("debug") === "1";

  try {
    if (debug) {
      return NextResponse.json({ raw: await leopards.getRawCities() });
    }
    const cities = await leopards.getCities();
    return NextResponse.json({ cities });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load Leopards city list.");
  }
}
