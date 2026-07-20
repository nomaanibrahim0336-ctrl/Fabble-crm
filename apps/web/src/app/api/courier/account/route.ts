import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/account — read-only courier account reference info:
 * Leopards' shipper account & settlement bank details, and PostEx's
 * registered pickup/return warehouse addresses (whichever couriers are
 * connected; either or both may be absent).
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const [leopards, postex] = await Promise.all([
    getConnectedLeopardsClient(supabase),
    getConnectedPostExClient(supabase),
  ]);
  if (!leopards && !postex) {
    return apiError(
      503,
      "COURIER_UNAVAILABLE",
      "Neither Leopards nor PostEx is connected. Connect one in Settings → Integrations.",
    );
  }

  const [shipperResult, banksResult, pickupAddressesResult] = await Promise.allSettled([
    leopards ? leopards.getShipperDetails() : Promise.resolve([]),
    leopards ? leopards.getBankList() : Promise.resolve([]),
    postex ? postex.getPickupAddresses() : Promise.resolve([]),
  ]);

  return NextResponse.json({
    shipper: shipperResult.status === "fulfilled" ? shipperResult.value : [],
    banks: banksResult.status === "fulfilled" ? banksResult.value : [],
    postex_pickup_addresses: pickupAddressesResult.status === "fulfilled" ? pickupAddressesResult.value : [],
  });
}
