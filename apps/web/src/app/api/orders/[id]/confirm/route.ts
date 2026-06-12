import { NextResponse } from "next/server";
import { canTransitionOrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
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

  const { data: defaultLocation, error: locationError } = await admin
    .from("locations")
    .select("id")
    .eq("is_default", true)
    .maybeSingle();
  if (locationError) return apiError(500, "DB_ERROR", locationError.message);

  if (defaultLocation) {
    for (const item of items ?? []) {
      if (!item.variant_id) continue;
      const { data: level, error: levelError } = await admin
        .from("inventory_levels")
        .select("id, committed")
        .eq("variant_id", item.variant_id)
        .eq("location_id", defaultLocation.id)
        .maybeSingle();
      if (levelError) return apiError(500, "DB_ERROR", levelError.message);
      if (level) {
        const { error } = await admin
          .from("inventory_levels")
          .update({ committed: level.committed + item.quantity })
          .eq("id", level.id);
        if (error) return apiError(500, "DB_ERROR", error.message);
      } else {
        const { error } = await admin.from("inventory_levels").insert({
          variant_id: item.variant_id,
          location_id: defaultLocation.id,
          available: 0,
          committed: item.quantity,
        });
        if (error) return apiError(500, "DB_ERROR", error.message);
      }
    }
  }

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "status_changed",
    detail: { from: order.status, to: "confirmed" },
    actor: `user:${check.auth.user.id}`,
  });

  await enqueueAutomationTrigger({ trigger: "order.confirmed", entityId: order.id });

  return NextResponse.json({ order: updated });
}
