import { NextResponse } from "next/server";
import { canTransitionOrderStatus, INVENTORY_COMMITTED_STATUSES } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { adjustCommittedInventory } from "@/lib/inventory";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/orders/:id/cancel — cancel an order (spec 6.2).
 *
 * Requires `{ reason: string }`. Guarded by the status transition map;
 * releases any committed inventory if the order had reached `confirmed` or
 * `packed`, and appends a `status_changed` timeline event.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const reason = body && typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason) {
    return apiError(400, "INVALID_BODY", "A cancellation reason is required.");
  }

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, status")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order) return apiError(404, "NOT_FOUND", "Order not found.");

  if (!canTransitionOrderStatus(order.status, "cancelled")) {
    return apiError(
      409,
      "INVALID_TRANSITION",
      `Order in status '${order.status}' cannot be cancelled.`,
    );
  }

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({ status: "cancelled", cancelled_reason: reason })
    .eq("id", order.id)
    .select("*")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  if (INVENTORY_COMMITTED_STATUSES.includes(order.status)) {
    // Release inventory committed at confirm time. RLS restricts
    // inventory_levels writes to owner/manager — use the service-role
    // client (orders.write already authorized this for agents, spec 6.2).
    const admin = createAdminClient();
    const { data: items, error: itemsError } = await admin
      .from("order_items")
      .select("variant_id, quantity")
      .eq("order_id", order.id);
    if (itemsError) return apiError(500, "DB_ERROR", itemsError.message);

    const { error: inventoryError } = await adjustCommittedInventory(
      admin,
      (items ?? [])
        .filter((item) => item.variant_id)
        .map((item) => ({ variantId: item.variant_id as string, delta: -item.quantity })),
    );
    if (inventoryError) return apiError(500, "DB_ERROR", inventoryError);
  }

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "status_changed",
    detail: { from: order.status, to: "cancelled", reason },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ order: updated });
}
