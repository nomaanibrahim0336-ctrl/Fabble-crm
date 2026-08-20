import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * DELETE /api/orders/:id/purge — permanently deletes an already-deleted
 * order, skipping the retention window (owner-only).
 *
 * Only ever operates on a row that already has `deleted_at` set — this is
 * the manual "delete now" action from /orders/deleted, not a shortcut around
 * the normal soft-delete. Mirrors the worker's daily purge job
 * (apps/worker/src/handlers/purge-deleted-orders.ts): shipments referencing
 * this order have to be removed first (that FK has no cascade, deliberately,
 * so a booking survives independently of its order), everything else
 * (order_items, order_timeline, fulfillment state/events, failed-delivery
 * costs) cascades automatically once the order row goes. Irreversible.
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.delete");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, deleted_at")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order) return apiError(404, "NOT_FOUND", "Order not found.");
  if (!order.deleted_at) return apiError(409, "NOT_DELETED", "Only a deleted order can be purged.");

  const { error: shipmentsError } = await supabase.from("shipments").delete().eq("order_id", order.id);
  if (shipmentsError) return apiError(500, "DB_ERROR", shipmentsError.message);

  const { error: deleteError } = await supabase.from("orders").delete().eq("id", order.id);
  if (deleteError) return apiError(500, "DB_ERROR", deleteError.message);

  return NextResponse.json({ ok: true });
}
