import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/loadsheet/history — recent load-sheet (batch performa)
 * generations for the Documents tab. Optional `?courier=leopards|postex`.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const url = new URL(request.url);
  const courier = url.searchParams.get("courier");

  let query = supabase
    .from("courier_load_sheets")
    .select("id, courier, external_id, cn_numbers, shipment_count, total_cod, rider_name, rider_code, pickup_address, created_at")
    .order("created_at", { ascending: false })
    .limit(40);

  if (courier === "leopards" || courier === "postex") {
    query = query.eq("courier", courier);
  }

  const { data, error } = await query;
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({
    sheets: (data ?? []).map((row) => ({
      id: row.id,
      courier: row.courier,
      externalId: row.external_id,
      cnNumbers: row.cn_numbers ?? [],
      shipmentCount: row.shipment_count,
      totalCod: Number(row.total_cod ?? 0),
      riderName: row.rider_name,
      riderCode: row.rider_code,
      pickupAddress: row.pickup_address,
      createdAt: row.created_at,
      canRedownload: row.courier === "leopards" && Boolean(row.external_id),
    })),
  });
}
