import { NextResponse } from "next/server";
import {
  canTransitionOrderStatus,
  INVENTORY_COMMITTED_STATUSES,
  ORDER_STATUSES,
  type OrderStatus,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { adjustCommittedInventory, releaseInventoryOnReturn } from "@/lib/inventory";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface BulkResult {
  order_id: string;
  ok: boolean;
  error?: string;
}

/**
 * POST /api/orders/bulk/status — bulk status change (spec 6.2).
 *
 * Body: `{ order_ids: string[], status: OrderStatus, reason?: string }`.
 * Each order is validated against the status-transition guard
 * (`canTransitionOrderStatus`) independently — illegal transitions are
 * skipped and reported per-order rather than failing the whole batch.
 * `cancelled` requires a `reason`. Transitions to `confirmed` commit
 * inventory and transitions to `cancelled` release previously-committed
 * inventory, mirroring `POST /api/orders/:id/confirm|cancel`. Booking a
 * courier is not a plain status change — use `POST /api/orders/bulk/book`.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return apiError(400, "INVALID_BODY", "Request body must be JSON.");

  const orderIds = body.order_ids;
  if (!Array.isArray(orderIds) || orderIds.length === 0 || !orderIds.every((id) => typeof id === "string")) {
    return apiError(400, "INVALID_BODY", "'order_ids' must be a non-empty array of strings.");
  }
  const status = body.status;
  if (typeof status !== "string" || !ORDER_STATUSES.includes(status as OrderStatus)) {
    return apiError(400, "INVALID_BODY", `'status' must be one of: ${ORDER_STATUSES.join(", ")}.`);
  }
  if (status === "booked") {
    return apiError(400, "INVALID_BODY", "Use POST /api/orders/bulk/book to transition orders to 'booked'.");
  }
  const targetStatus = status as OrderStatus;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (targetStatus === "cancelled" && !reason) {
    return apiError(400, "INVALID_BODY", "A cancellation reason is required.");
  }

  const supabase = createClient();
  const { data: orders, error: loadError } = await supabase
    .from("orders")
    .select("id, status")
    .in("id", orderIds as string[]);
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);

  const orderById = new Map((orders ?? []).map((o) => [o.id, o]));
  const admin = createAdminClient();
  const { data: defaultLocation, error: locationError } = await admin
    .from("locations")
    .select("id")
    .eq("is_default", true)
    .maybeSingle();
  if (locationError) return apiError(500, "DB_ERROR", locationError.message);

  const results: BulkResult[] = [];
  const now = new Date().toISOString();

  for (const orderId of orderIds as string[]) {
    const order = orderById.get(orderId);
    if (!order) {
      results.push({ order_id: orderId, ok: false, error: "Order not found." });
      continue;
    }
    if (!canTransitionOrderStatus(order.status, targetStatus)) {
      results.push({
        order_id: orderId,
        ok: false,
        error: `Order in status '${order.status}' cannot transition to '${targetStatus}'.`,
      });
      continue;
    }

    const update: Record<string, unknown> =
      targetStatus === "confirmed"
        ? { status: targetStatus, confirmed_at: now, confirmation_method: "manual" }
        : targetStatus === "cancelled"
          ? { status: targetStatus, cancelled_reason: reason }
          : { status: targetStatus };

    // Optimistic lock: without `.eq("status", order.status)`, two concurrent
    // bulk-status requests touching an overlapping set of orders could each
    // pass the canTransitionOrderStatus check above and each adjust
    // committed inventory below for the same order -- double-committing or
    // double-releasing stock. Matches the claim pattern already used by
    // book-courier/confirm/cancel; this bulk route never had it.
    const { data: updatedRow, error: updateError } = await supabase
      .from("orders")
      .update(update)
      .eq("id", orderId)
      .eq("status", order.status)
      .select("id")
      .maybeSingle();
    if (updateError) {
      results.push({ order_id: orderId, ok: false, error: updateError.message });
      continue;
    }
    if (!updatedRow) {
      results.push({
        order_id: orderId,
        ok: false,
        error: "Order status changed before this request could apply.",
      });
      continue;
    }

    if (defaultLocation) {
      if (targetStatus === "confirmed") {
        await adjustCommitted(admin, orderId, 1);
      } else if (targetStatus === "cancelled" && INVENTORY_COMMITTED_STATUSES.includes(order.status)) {
        await adjustCommitted(admin, orderId, -1);
      }
    }
    if (targetStatus === "returned") {
      // The committed-inventory hold placed at confirm-time is never
      // released except on cancel -- a manual mark-as-returned means the
      // stock is physically back, so release it here too (mirrors the
      // courier-driven return paths in webhooks/leopards, shipments/sync,
      // shipments/[id]/track).
      await releaseInventoryOnReturn(admin, orderId);
    }

    await supabase.from("order_timeline").insert({
      order_id: orderId,
      event: "status_changed",
      detail:
        targetStatus === "cancelled"
          ? { from: order.status, to: targetStatus, reason, source: "bulk" }
          : { from: order.status, to: targetStatus, source: "bulk" },
      actor: `user:${check.auth.user.id}`,
    });

    if (targetStatus === "confirmed") {
      await enqueueAutomationTrigger({ trigger: "order.confirmed", entityId: orderId });
    }

    results.push({ order_id: orderId, ok: true });
  }

  return NextResponse.json({ results });
}

/**
 * Adjusts `inventory_levels.committed` for every line item of an order by
 * `sign * quantity`, delegating to the shared helper.
 *
 * This was previously a second, hand-written copy of that helper's logic —
 * a select-then-update per line item, which lost updates under concurrency
 * and overcommitted/overreleased stock. Note the optimistic lock on the
 * order row earlier in this route did NOT protect against it: two bulk
 * requests touching *different* orders that share a variant each pass their
 * own per-order claim and then race on the same `inventory_levels` row.
 * The shared helper now routes every delta through the atomic
 * `adjust_committed_inventory` RPC.
 */
async function adjustCommitted(
  admin: ReturnType<typeof createAdminClient>,
  orderId: string,
  sign: 1 | -1,
): Promise<void> {
  const { data: items } = await admin.from("order_items").select("variant_id, quantity").eq("order_id", orderId);
  await adjustCommittedInventory(
    admin,
    (items ?? [])
      .filter((item) => item.variant_id)
      .map((item) => ({ variantId: item.variant_id as string, delta: sign * item.quantity })),
  );
}
