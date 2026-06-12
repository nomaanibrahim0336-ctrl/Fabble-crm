import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/shipments/cod-settle — bulk mark delivered shipments as
 * COD-settled (spec 6.7 COD Reconciliation tab). Body: `{ shipment_ids: string[] }`.
 * Requires `cod.settle` (owner/manager); the `shipments` table also enforces
 * this column-level rule via `trg_shipments_cod_settlement_guard`.
 */
export async function POST(request: Request) {
  const check = await requireRole("cod.settle");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const shipmentIds = body?.shipment_ids;
  if (!Array.isArray(shipmentIds) || shipmentIds.length === 0 || !shipmentIds.every((id) => typeof id === "string")) {
    return apiError(400, "INVALID_BODY", "'shipment_ids' must be a non-empty array of strings.");
  }

  const supabase = createClient();
  const { data, error } = await supabase
    .from("shipments")
    .update({ cod_settled: true, cod_settled_at: new Date().toISOString() })
    .in("id", shipmentIds)
    .eq("status", "delivered")
    .eq("cod_settled", false)
    .select("id");
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ settled: (data ?? []).length });
}
