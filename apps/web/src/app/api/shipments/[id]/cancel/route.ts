import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/shipments/:id/cancel — cancels a not-yet-delivered booking with
 * the courier. Leopards (`cancelBookedPackets`) and PostEx (`cancel-order`);
 * other couriers return 501. Marks the shipment `cancelled` and writes an
 * `order_timeline` event on success.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: shipment, error: loadError } = await supabase
    .from("shipments")
    .select("id, order_id, courier, cn_number, status")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!shipment) return apiError(404, "NOT_FOUND", "Shipment not found.");
  if (!shipment.cn_number) return apiError(400, "NO_CN", "Shipment has no consignment number to cancel.");
  if (shipment.status === "cancelled") return apiError(400, "ALREADY_CANCELLED", "Shipment is already cancelled.");

  if (shipment.courier !== "leopards" && shipment.courier !== "postex") {
    return apiError(501, "NOT_IMPLEMENTED", `Cancelling a '${shipment.courier}' shipment is not yet implemented.`);
  }

  try {
    if (shipment.courier === "postex") {
      const postex = await getConnectedPostExClient(supabase);
      if (!postex) {
        return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
      }
      await postex.cancelOrder(shipment.cn_number);
    } else {
      const leopards = await getConnectedLeopardsClient(supabase);
      if (!leopards) {
        return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
      }
      await leopards.cancelShipment([shipment.cn_number]);
    }
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Courier cancel failed.");
  }

  // Optimistic lock (matching the booking-claim pattern used elsewhere, and
  // the bulk/cancel route): without the `.eq("status", shipment.status)`
  // guard, two concurrent requests targeting the same shipment (a
  // double-click, or a retry) would each pass every check above and each
  // write their own order_timeline event -- confirmed under load testing
  // against this exact gap in the bulk route, where it produced 1,000+
  // duplicate "shipment_cancelled" entries for one real cancellation. This
  // single-shipment route had the same gap but never got the fix.
  const { data: updated, error: updateError } = await supabase
    .from("shipments")
    .update({ status: "cancelled" })
    .eq("id", shipment.id)
    .eq("status", shipment.status)
    .select("id")
    .maybeSingle();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);
  if (!updated) {
    // Another concurrent request already flipped this shipment's status --
    // the courier-side cancel above already went through, so report
    // success without a second timeline write.
    return NextResponse.json({ cancelled: true });
  }

  await supabase.from("order_timeline").insert({
    order_id: shipment.order_id,
    event: "shipment_cancelled",
    detail: { courier: shipment.courier, cn_number: shipment.cn_number },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ cancelled: true });
}
