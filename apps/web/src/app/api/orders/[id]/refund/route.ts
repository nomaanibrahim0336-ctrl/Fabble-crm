import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/orders/:id/refund — record a partial (or full) monetary refund on a
 * DELIVERED order where the customer keeps the goods.
 *
 * This is the "money back, goods kept" case — distinct from a return (which
 * restocks inventory and zeroes the order). It only writes `refund_amount`,
 * which `pl_net_revenue` subtracts, so the P&L reflects the refund while COGS
 * and inventory stay untouched. The order stays `delivered`.
 *
 * `refund_amount` is the cumulative total refunded on the order (not an
 * increment), so this doubles as a correction. It is capped at the order's net
 * merchandise value (subtotal − discount); refunding more would drive that
 * order's revenue negative. owner/manager only (accounting.edit).
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return apiError(400, "INVALID_BODY", "Request body must be JSON.");

  const refundAmount = body.refund_amount;
  if (typeof refundAmount !== "number" || !Number.isFinite(refundAmount) || refundAmount < 0) {
    return apiError(400, "INVALID_BODY", "'refund_amount' must be a non-negative number.");
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, status, subtotal, discount, refund_amount, deleted_at")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order || order.deleted_at) return apiError(404, "NOT_FOUND", "Order not found.");

  if (order.status !== "delivered") {
    return apiError(
      409,
      "NOT_REFUNDABLE",
      `Only delivered orders can be partially refunded (this order is '${order.status}'). Use a return to send goods back.`,
    );
  }

  const netValue = Number(order.subtotal ?? 0) - Number(order.discount ?? 0);
  if (refundAmount > netValue) {
    return apiError(
      400,
      "REFUND_TOO_LARGE",
      `Refund cannot exceed the order's net value (${netValue.toFixed(2)}).`,
    );
  }

  const previous = Number(order.refund_amount ?? 0);
  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({ refund_amount: refundAmount })
    .eq("id", order.id)
    .select("*")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "refund_recorded",
    detail: { previous_refund: previous, new_refund: refundAmount, reason: reason || null },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ order: updated });
}
