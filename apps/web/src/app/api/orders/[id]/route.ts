import { NextResponse } from "next/server";
import {
  computeOrderTotals,
  INVENTORY_COMMITTED_STATUSES,
  normalizeOrderShippingPhone,
  validateDiscount,
  type OrderStatus,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { adjustCommittedInventory } from "@/lib/inventory";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/** Statuses where the shipping address/notes/items can still be edited (before booking, spec 6.2). */
const EDITABLE_STATUSES = new Set(["new", "confirming", "confirmed", "packed"]);

interface ItemInput {
  variant_id: string;
  quantity: number;
  unit_price?: number;
}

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
    .select("id, status, shipping_fee, discount")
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

  if (typeof update.shipping_phone === "string" && update.shipping_phone.trim() !== "") {
    const local = normalizeOrderShippingPhone(update.shipping_phone);
    if (!local) {
      return apiError(400, "INVALID_PHONE", "Enter a valid Pakistani mobile number (03XXXXXXXXX).");
    }
    update.shipping_phone = local;
  }

  let shippingFee = Number(order.shipping_fee ?? 0);
  if ("shipping_fee" in body) {
    if (typeof body.shipping_fee !== "number" || !Number.isFinite(body.shipping_fee) || body.shipping_fee < 0) {
      return apiError(400, "INVALID_BODY", "'shipping_fee' must be a non-negative finite number.");
    }
    shippingFee = body.shipping_fee;
  }
  let discount = Number(order.discount ?? 0);
  if ("discount" in body) {
    if (typeof body.discount !== "number" || !Number.isFinite(body.discount) || body.discount < 0) {
      return apiError(400, "INVALID_BODY", "'discount' must be a non-negative finite number.");
    }
    discount = body.discount;
  }

  let itemInputs: ItemInput[] | null = null;
  if ("items" in body) {
    const items = body.items;
    if (!Array.isArray(items) || items.length === 0) {
      return apiError(400, "INVALID_BODY", "'items' must be a non-empty array.");
    }
    itemInputs = [];
    for (const item of items as unknown[]) {
      const record = item as Record<string, unknown>;
      if (
        !item ||
        typeof item !== "object" ||
        typeof record.variant_id !== "string" ||
        typeof record.quantity !== "number" ||
        !Number.isInteger(record.quantity as number) ||
        (record.quantity as number) <= 0
      ) {
        return apiError(400, "INVALID_BODY", "Each item needs a 'variant_id' and a positive integer 'quantity'.");
      }
      if ("unit_price" in record && (typeof record.unit_price !== "number" || record.unit_price < 0)) {
        return apiError(400, "INVALID_BODY", "'unit_price' must be a non-negative number.");
      }
      itemInputs.push(item as unknown as ItemInput);
    }
  }

  if (Object.keys(update).length === 0 && !itemInputs && !("shipping_fee" in body) && !("discount" in body)) {
    return apiError(400, "INVALID_BODY", "No editable fields provided.");
  }

  const admin = createAdminClient();

  if (itemInputs) {
    // Aggregate by variant in case the same variant appears in multiple rows.
    const quantityByVariant = new Map<string, number>();
    const priceOverrideByVariant = new Map<string, number>();
    for (const item of itemInputs) {
      quantityByVariant.set(item.variant_id, (quantityByVariant.get(item.variant_id) ?? 0) + item.quantity);
      if (typeof item.unit_price === "number") {
        priceOverrideByVariant.set(item.variant_id, item.unit_price);
      }
    }

    const { data: variants, error: variantError } = await admin
      .from("variants")
      .select("id, sku, option1, option2, price, products(title)")
      .in("id", Array.from(quantityByVariant.keys()));
    if (variantError) return apiError(500, "DB_ERROR", variantError.message);
    const variantById = new Map((variants ?? []).map((v) => [v.id, v as unknown as Record<string, unknown>]));
    for (const variantId of quantityByVariant.keys()) {
      if (!variantById.has(variantId)) {
        return apiError(400, "INVALID_BODY", `Unknown variant: ${variantId}`);
      }
    }

    if (INVENTORY_COMMITTED_STATUSES.includes(order.status as OrderStatus)) {
      const { data: existingItems, error: existingItemsError } = await admin
        .from("order_items")
        .select("variant_id, quantity")
        .eq("order_id", order.id);
      if (existingItemsError) return apiError(500, "DB_ERROR", existingItemsError.message);

      const oldQuantityByVariant = new Map<string, number>();
      for (const item of existingItems ?? []) {
        if (!item.variant_id) continue;
        oldQuantityByVariant.set(item.variant_id, (oldQuantityByVariant.get(item.variant_id) ?? 0) + item.quantity);
      }

      const variantIds = new Set([...quantityByVariant.keys(), ...oldQuantityByVariant.keys()]);
      const deltas = Array.from(variantIds, (variantId) => ({
        variantId,
        delta: (quantityByVariant.get(variantId) ?? 0) - (oldQuantityByVariant.get(variantId) ?? 0),
      }));

      const increases = deltas.filter((d) => d.delta > 0);
      if (increases.length > 0) {
        const { data: levels, error: levelsError } = await admin
          .from("inventory_levels")
          .select("variant_id, available, committed")
          .in("variant_id", increases.map((d) => d.variantId));
        if (levelsError) return apiError(500, "DB_ERROR", levelsError.message);
        const levelByVariant = new Map((levels ?? []).map((l) => [l.variant_id, l]));
        for (const { variantId, delta } of increases) {
          const level = levelByVariant.get(variantId);
          const free = level ? level.available - level.committed : 0;
          if (delta > free) {
            return apiError(409, "INSUFFICIENT_STOCK", `Not enough stock to increase quantity for variant ${variantId}.`);
          }
        }
      }

      const { error: inventoryError } = await adjustCommittedInventory(admin, deltas);
      if (inventoryError) return apiError(500, "DB_ERROR", inventoryError);
    }

    const orderItems = Array.from(quantityByVariant.entries()).map(([variantId, quantity]) => {
      const variant = variantById.get(variantId)!;
      const catalogPrice = typeof variant.price === "number" ? variant.price : Number(variant.price ?? 0);
      const unitPrice = priceOverrideByVariant.get(variantId) ?? catalogPrice;
      const product = variant.products as { title: string | null } | null;
      const parts = [variant.option1, variant.option2].filter(Boolean);
      const title = [product?.title, parts.length > 0 ? parts.join(" / ") : null].filter(Boolean).join(" — ");
      return {
        order_id: order.id,
        variant_id: variantId,
        title: title || (variant.sku as string | null) || "Item",
        sku: variant.sku as string | null,
        quantity,
        unit_price: unitPrice,
        total: Math.round(unitPrice * quantity * 100) / 100,
      };
    });

    const { error: deleteItemsError } = await admin.from("order_items").delete().eq("order_id", order.id);
    if (deleteItemsError) return apiError(500, "DB_ERROR", deleteItemsError.message);
    const { error: insertItemsError } = await admin.from("order_items").insert(orderItems);
    if (insertItemsError) return apiError(500, "DB_ERROR", insertItemsError.message);

    const totals = computeOrderTotals({
      lineTotals: orderItems.map((item) => item.total),
      shippingFee,
      discount,
    });
    const discountError = validateDiscount(discount, totals.subtotal, shippingFee);
    if (discountError) return apiError(400, "INVALID_BODY", discountError);
    update.subtotal = totals.subtotal;
    update.shipping_fee = totals.shippingFee;
    update.discount = totals.discount;
    update.total = totals.total;
  } else if ("shipping_fee" in body || "discount" in body) {
    const { data: currentItems, error: currentItemsError } = await supabase
      .from("order_items")
      .select("total")
      .eq("order_id", order.id);
    if (currentItemsError) return apiError(500, "DB_ERROR", currentItemsError.message);
    const totals = computeOrderTotals({
      lineTotals: (currentItems ?? []).map((item) => Number(item.total ?? 0)),
      shippingFee,
      discount,
    });
    const discountError = validateDiscount(discount, totals.subtotal, shippingFee);
    if (discountError) return apiError(400, "INVALID_BODY", discountError);
    update.shipping_fee = totals.shippingFee;
    update.discount = totals.discount;
    update.total = totals.total;
  }

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update(update)
    .eq("id", order.id)
    .select("*")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  if (itemInputs) {
    await supabase.from("order_timeline").insert({
      order_id: order.id,
      event: "order_edited",
      detail: { items_changed: true },
      actor: `user:${check.auth.user.id}`,
    });
  }

  return NextResponse.json({ order: updated });
}

/**
 * DELETE /api/orders/:id — soft-delete an order (owner-only).
 *
 * Releases any committed inventory, sets `deleted_at`, and appends a
 * timeline event. The order is hidden from the list view but stays in the
 * database for records/audit.
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.delete");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: order, error: loadError } = await supabase
    .from("orders")
    .select("id, status, deleted_at")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!order) return apiError(404, "NOT_FOUND", "Order not found.");
  if (order.deleted_at) return apiError(409, "ALREADY_DELETED", "This order has already been deleted.");

  if (INVENTORY_COMMITTED_STATUSES.includes(order.status as OrderStatus)) {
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

  const now = new Date().toISOString();
  const { error: updateError } = await supabase.from("orders").update({ deleted_at: now }).eq("id", order.id);
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "order_deleted",
    detail: { deleted_at: now },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ ok: true });
}
