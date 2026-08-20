import { NextResponse } from "next/server";
import { INVENTORY_COMMITTED_STATUSES, type OrderStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { adjustCommittedInventory } from "@/lib/inventory";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface BulkResult {
  order_id: string;
  ok: boolean;
  error?: string;
}

/**
 * POST /api/orders/bulk/delete — soft-delete many orders at once (owner-only).
 *
 * Body: `{ order_ids: string[] }`. Mirrors DELETE /api/orders/:id per order:
 * releases any committed inventory, sets `deleted_at`, and appends a timeline
 * event — orders are hidden from the list view but kept in the database for
 * records. Already-deleted or missing orders are reported per-order rather
 * than failing the whole batch, matching the other bulk routes.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.delete");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return apiError(400, "INVALID_BODY", "Request body must be JSON.");

  const orderIds = body.order_ids;
  if (!Array.isArray(orderIds) || orderIds.length === 0 || !orderIds.every((id) => typeof id === "string")) {
    return apiError(400, "INVALID_BODY", "'order_ids' must be a non-empty array of strings.");
  }

  const supabase = createClient();
  const { data: orders, error: loadError } = await supabase
    .from("orders")
    .select("id, status, deleted_at")
    .in("id", orderIds as string[]);
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);

  const orderById = new Map((orders ?? []).map((o) => [o.id, o]));
  const admin = createAdminClient();
  const results: BulkResult[] = [];
  const now = new Date().toISOString();

  for (const orderId of orderIds as string[]) {
    const order = orderById.get(orderId);
    if (!order) {
      results.push({ order_id: orderId, ok: false, error: "Order not found." });
      continue;
    }
    if (order.deleted_at) {
      results.push({ order_id: orderId, ok: false, error: "This order has already been deleted." });
      continue;
    }

    if (INVENTORY_COMMITTED_STATUSES.includes(order.status as OrderStatus)) {
      const { data: items, error: itemsError } = await admin
        .from("order_items")
        .select("variant_id, quantity")
        .eq("order_id", order.id);
      if (itemsError) {
        results.push({ order_id: orderId, ok: false, error: itemsError.message });
        continue;
      }
      const { error: inventoryError } = await adjustCommittedInventory(
        admin,
        (items ?? [])
          .filter((item) => item.variant_id)
          .map((item) => ({ variantId: item.variant_id as string, delta: -item.quantity })),
      );
      if (inventoryError) {
        results.push({ order_id: orderId, ok: false, error: inventoryError });
        continue;
      }
    }

    // Optimistic lock, same reasoning as bulk/status: without this, a
    // concurrent request touching the same order could race the
    // committed-inventory release above against a second release.
    const { data: updatedRow, error: updateError } = await supabase
      .from("orders")
      .update({ deleted_at: now })
      .eq("id", order.id)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();
    if (updateError) {
      results.push({ order_id: orderId, ok: false, error: updateError.message });
      continue;
    }
    if (!updatedRow) {
      results.push({ order_id: orderId, ok: false, error: "Order was already deleted before this request could apply." });
      continue;
    }

    await supabase.from("order_timeline").insert({
      order_id: order.id,
      event: "order_deleted",
      detail: { deleted_at: now, source: "bulk" },
      actor: `user:${check.auth.user.id}`,
    });

    results.push({ order_id: orderId, ok: true });
  }

  return NextResponse.json({ results });
}
