import { NextResponse } from "next/server";
import { canTransitionOrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { adjustCommittedInventory } from "@/lib/inventory";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/orders/:id/confirm — manually confirm a COD order (spec 6.2).
 *
 * Legal from `new` or `confirming`. Sets `confirmed_at` and
 * `confirmation_method='manual'`, commits inventory for each line item at
 * the default location, and appends a `status_changed` timeline event.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, status")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order) return apiError(404, "NOT_FOUND", "Order not found.");

  if (!canTransitionOrderStatus(order.status, "confirmed")) {
    return apiError(
      409,
      "INVALID_TRANSITION",
      `Order in status '${order.status}' cannot be confirmed.`,
    );
  }

  const now = new Date().toISOString();
  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({ status: "confirmed", confirmed_at: now, confirmation_method: "manual" })
    .eq("id", order.id)
    .select("*")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  // Commit inventory for each line item at the default location. RLS
  // restricts inventory_levels writes to owner/manager, so use the
  // service-role client — the orders.write check above already authorized
  // this action for agents too (spec 6.2).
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
      .map((item) => ({ variantId: item.variant_id as string, delta: item.quantity })),
  );
  if (inventoryError) return apiError(500, "DB_ERROR", inventoryError);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "status_changed",
    detail: { from: order.status, to: "confirmed" },
    actor: `user:${check.auth.user.id}`,
  });

  await enqueueAutomationTrigger({ trigger: "order.confirmed", entityId: order.id });

  return NextResponse.json({ order: updated });
}
