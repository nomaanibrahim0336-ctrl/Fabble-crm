import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/** Statuses where the shipping address/notes can still be edited (before booking, spec 6.2). */
const EDITABLE_STATUSES = new Set(["new", "confirming", "confirmed", "packed"]);

/**
 * GET /api/orders/:id — order detail with items, customer and timeline
 * (spec 6.2 / 8).
 */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("*")
    .eq("id", params.id)
    .maybeSingle();
  if (orderError) {
    return apiError(500, "DB_ERROR", orderError.message);
  }
  if (!order) {
    return apiError(404, "NOT_FOUND", "Order not found.");
  }

  const [{ data: items, error: itemsError }, { data: timeline, error: timelineError }] =
    await Promise.all([
      supabase
        .from("order_items")
        .select("id, variant_id, title, sku, quantity, unit_price, total")
        .eq("order_id", order.id)
        .order("created_at", { ascending: true }),
      supabase
        .from("order_timeline")
        .select("id, event, detail, actor, created_at")
        .eq("order_id", order.id)
        .order("created_at", { ascending: false }),
    ]);
  if (itemsError) return apiError(500, "DB_ERROR", itemsError.message);
  if (timelineError) return apiError(500, "DB_ERROR", timelineError.message);

  let customer = null;
  if (order.customer_id) {
    const { data, error } = await supabase
      .from("customers")
      .select("id, full_name, phone, city, cod_risk_score, total_orders, total_returned")
      .eq("id", order.customer_id)
      .maybeSingle();
    if (error) return apiError(500, "DB_ERROR", error.message);
    customer = data;
  }

  return NextResponse.json({
    order,
    items: items ?? [],
    timeline: timeline ?? [],
    customer,
  });
}

/**
 * PATCH /api/orders/:id — edit the shipping address/notes (spec 6.2).
 * Only allowed while the order hasn't been booked with a courier yet.
 */
export async function PATCH(request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return apiError(400, "INVALID_BODY", "Request body must be JSON.");
  }

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, status")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order) return apiError(404, "NOT_FOUND", "Order not found.");

  if (!EDITABLE_STATUSES.has(order.status)) {
    return apiError(
      409,
      "NOT_EDITABLE",
      `Order in status '${order.status}' can no longer be edited.`,
    );
  }

  const allowedFields = [
    "shipping_name",
    "shipping_phone",
    "shipping_address",
    "shipping_city",
    "internal_notes",
  ] as const;
  const update: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (field in body) {
      const value = body[field];
      if (value !== null && typeof value !== "string") {
        return apiError(400, "INVALID_BODY", `'${field}' must be a string or null.`);
      }
      update[field] = value;
    }
  }
  if (Object.keys(update).length === 0) {
    return apiError(400, "INVALID_BODY", "No editable fields provided.");
  }

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update(update)
    .eq("id", order.id)
    .select("*")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  return NextResponse.json({ order: updated });
}
