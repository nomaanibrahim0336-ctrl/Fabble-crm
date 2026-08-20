import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/orders/:id/restore — undoes a soft-delete (owner-only, same
 * capability as DELETE /api/orders/:id).
 *
 * Only clears `deleted_at` and appends a timeline event — it does not
 * re-commit inventory that was released at delete time (see
 * DELETE /api/orders/:id), since stock may have already moved on to another
 * order in the interim; re-committing here could double-hold it.
 */
export async function POST(_request: Request, { params }: RouteContext) {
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
  if (!order.deleted_at) return apiError(409, "NOT_DELETED", "This order is not deleted.");

  const { error: updateError } = await supabase.from("orders").update({ deleted_at: null }).eq("id", order.id);
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "order_restored",
    detail: {},
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ ok: true });
}
