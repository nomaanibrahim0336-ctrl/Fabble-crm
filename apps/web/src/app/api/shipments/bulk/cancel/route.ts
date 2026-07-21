import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_SHIPMENTS = 100;

interface BulkCancelResult {
  shipment_id: string;
  ok: boolean;
  error?: string;
}

/**
 * POST /api/shipments/bulk/cancel — cancel multiple not-yet-picked bookings
 * in one action (Leopards + PostEx). Body: `{ shipment_ids: string[] }`.
 * Each shipment is validated and cancelled independently; failures are
 * reported per-shipment rather than failing the whole batch, mirroring the
 * single-shipment `/api/shipments/:id/cancel` behaviour. The courier
 * clients are loaded once and reused across the batch.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const shipmentIds = body?.shipment_ids;
  if (
    !Array.isArray(shipmentIds) ||
    shipmentIds.length === 0 ||
    !shipmentIds.every((id) => typeof id === "string")
  ) {
    return apiError(400, "INVALID_BODY", "'shipment_ids' must be a non-empty array of strings.");
  }
  if (shipmentIds.length > MAX_SHIPMENTS) {
    return apiError(400, "TOO_MANY", `At most ${MAX_SHIPMENTS} shipments can be cancelled at once.`);
  }

  const supabase = createClient();
  const { data: shipments, error: loadError } = await supabase
    .from("shipments")
    .select("id, order_id, courier, cn_number, status")
    .in("id", shipmentIds as string[]);
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);

  const byId = new Map((shipments ?? []).map((s) => [s.id, s]));
  const results: BulkCancelResult[] = [];

  // Load each courier client at most once for the whole batch.
  const leopards = await getConnectedLeopardsClient(supabase);
  const postex = await getConnectedPostExClient(supabase);

  for (const shipmentId of shipmentIds as string[]) {
    const shipment = byId.get(shipmentId);
    if (!shipment) {
      results.push({ shipment_id: shipmentId, ok: false, error: "Shipment not found." });
      continue;
    }
    if (!shipment.cn_number) {
      results.push({ shipment_id: shipmentId, ok: false, error: "No consignment number to cancel." });
      continue;
    }
    if (shipment.status === "cancelled") {
      results.push({ shipment_id: shipmentId, ok: false, error: "Already cancelled." });
      continue;
    }
    if (shipment.courier !== "leopards" && shipment.courier !== "postex") {
      results.push({ shipment_id: shipmentId, ok: false, error: `Cancelling a '${shipment.courier}' shipment is not supported.` });
      continue;
    }

    try {
      if (shipment.courier === "postex") {
        if (!postex) {
          results.push({ shipment_id: shipmentId, ok: false, error: "PostEx is not connected." });
          continue;
        }
        await postex.cancelOrder(shipment.cn_number);
      } else {
        if (!leopards) {
          results.push({ shipment_id: shipmentId, ok: false, error: "Leopards is not connected." });
          continue;
        }
        await leopards.cancelShipment([shipment.cn_number]);
      }
    } catch (err) {
      results.push({ shipment_id: shipmentId, ok: false, error: err instanceof Error ? err.message : "Courier cancel failed." });
      continue;
    }

    const { error: updateError } = await supabase.from("shipments").update({ status: "cancelled" }).eq("id", shipment.id);
    if (updateError) {
      results.push({ shipment_id: shipmentId, ok: false, error: updateError.message });
      continue;
    }

    await supabase.from("order_timeline").insert({
      order_id: shipment.order_id,
      event: "shipment_cancelled",
      detail: { courier: shipment.courier, cn_number: shipment.cn_number, source: "bulk" },
      actor: `user:${check.auth.user.id}`,
    });

    results.push({ shipment_id: shipmentId, ok: true });
  }

  return NextResponse.json({
    results,
    cancelled: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
  });
}
