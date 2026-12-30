import type { SupabaseClient } from "@supabase/supabase-js";
import { upsertCustomerByIdentity, normalizeOrderShippingPhone } from "@fabble/shared";

import {
  errMsg,
  fullName,
  joinAddress,
  log,
  mapPaymentMethod,
  mapPaymentStatus,
  maskPhone,
  parseAttribution,
  pickOrderPhone,
  sumShippingFee,
  toIdString,
  toNumber,
  type ShopifyOrderPayload,
} from "./util";

interface ExistingOrder {
  id: string;
  status: string;
}

/**
 * Resolves (or creates) the customer for an order and upserts the order +
 * its line items. Shared by `orders/create` and `orders/updated`.
 *
 * Status handling (spec 6.2 status machine — enforced fully by the orders
 * module in a later step): a brand-new order is inserted as 'new'. An
 * existing order's `status` is NEVER regressed by a webhook sync — once the
 * Hub has progressed an order (confirmed, booked, ...), Shopify-side edits
 * only update the mutable commercial/shipping fields, not the workflow
 * status. The one exception is `cancelled_at`, handled by
 * {@link applyCancellationIfPresent}.
 *
 * Inventory is intentionally NOT touched here — spec 6.2 commits stock on
 * `confirmed` and deducts on `booked`, both of which happen in the orders
 * module, not on raw order ingestion.
 */
export async function upsertOrderFromShopify(
  order: ShopifyOrderPayload,
  supabase: SupabaseClient,
): Promise<{ orderId: string; isNew: boolean }> {
  const shopifyOrderId = toIdString(order.id);
  if (!shopifyOrderId) {
    throw new Error("Shopify order payload missing id");
  }

  const { data: existing, error: existingError } = await supabase
    .from("orders")
    .select("id, status")
    .eq("shopify_order_id", shopifyOrderId)
    .maybeSingle<ExistingOrder>();
  if (existingError) {
    throw new Error(`lookup existing order failed: ${existingError.message}`);
  }

  // --- 1. Identity resolution (spec 4.3) -----------------------------------
  const phone = pickOrderPhone(order);
  const shippingAddress = order.shipping_address;
  const customer = order.customer;
  const rawShippingPhone = shippingAddress?.phone ?? null;
  const shipping_phone = rawShippingPhone ? normalizeOrderShippingPhone(rawShippingPhone) : null;

  let customerId: string | null = null;
  try {
    customerId = await upsertCustomerByIdentity(supabase, {
      phone,
      shopify_customer_id: toIdString(customer?.id),
      email: customer?.email ?? null,
      full_name:
        shippingAddress?.name ?? fullName(customer?.first_name, customer?.last_name),
      city: shippingAddress?.city ?? null,
      address: joinAddress(shippingAddress?.address1, shippingAddress?.address2),
      source: "shopify",
    });
  } catch (error) {
    // An order with no resolvable identity (no phone, no customer) is rare
    // but not fatal — store the order without a customer link rather than
    // failing the whole job.
    log("warn", "could not resolve customer identity for order", {
      shopifyOrderId,
      phone: maskPhone(phone),
      error: errMsg(error),
    });
  }

  // --- 2. Upsert the order row ---------------------------------------------
  const values: Record<string, unknown> = {
    shopify_order_id: shopifyOrderId,
    order_number: order.name ?? null,
    customer_id: customerId,
    channel: "shopify",
    payment_method: mapPaymentMethod(order.gateway, order.payment_gateway_names),
    payment_status: mapPaymentStatus(order.financial_status),
    subtotal: toNumber(order.subtotal_price),
    shipping_fee: sumShippingFee(order),
    discount: toNumber(order.total_discounts) ?? 0,
    total: toNumber(order.total_price),
    shipping_name: shippingAddress?.name ?? null,
    shipping_phone,
    shipping_address: joinAddress(shippingAddress?.address1, shippingAddress?.address2),
    shipping_city: shippingAddress?.city ?? null,
    attribution: parseAttribution(order),
  };

  // Backfills must use the original Shopify order date, not the time the
  // CRM happened to import it. Reconciles also repair previously imported
  // orders when Shopify supplies a valid creation timestamp.
  if (order.created_at && Number.isFinite(Date.parse(order.created_at))) {
    values.created_at = new Date(order.created_at).toISOString();
  }

  let orderId: string;
  if (existing) {
    const { error } = await supabase.from("orders").update(values).eq("id", existing.id);
    if (error) throw new Error(`update order failed: ${error.message}`);
    orderId = existing.id;
  } else {
    values.status = "new";
    const { data, error } = await supabase
      .from("orders")
      .insert(values)
      .select("id")
      .single<{ id: string }>();
    if (error || !data) {
      throw new Error(`insert order failed: ${error?.message ?? "no row returned"}`);
    }
    orderId = data.id;
  }

  // --- 3. Replace order_items from line_items -------------------------------
  await replaceOrderItems(supabase, orderId, order);

  // --- 4. Cancellation sync (orders/updated may carry cancelled_at) --------
  await applyCancellationIfPresent(supabase, orderId, existing, order);

  // --- 5. Timeline -----------------------------------------------------------
  await supabase.from("order_timeline").insert({
    order_id: orderId,
    event: existing ? "order_updated" : "order_created",
    detail: { shopify_order_id: shopifyOrderId, name: order.name ?? null },
    actor: "webhook",
  });

  log("info", existing ? "order updated" : "order created", {
    orderId,
    shopifyOrderId,
    phone: maskPhone(phone),
  });

  return { orderId, isNew: !existing };
}

/**
 * Replaces `order_items` for a Shopify order. Previously this deleted every
 * existing row FIRST, then did variant lookups and the insert -- if the
 * insert failed partway (a real, observed failure mode: variant lookup or
 * insert errors after the delete already committed), the order was left
 * with zero line items. Now the new rows are read/built and inserted
 * FIRST, and only the now-stale old rows (tracked by id before the insert)
 * are deleted afterward -- a failure here leaves old+new rows briefly
 * coexisting (extra data, safely re-runnable) rather than losing every
 * line item on the order.
 */
async function replaceOrderItems(
  supabase: SupabaseClient,
  orderId: string,
  order: ShopifyOrderPayload,
): Promise<void> {
  const lineItems = order.line_items ?? [];

  const { data: existingItems, error: existingError } = await supabase
    .from("order_items")
    .select("id")
    .eq("order_id", orderId);
  if (existingError) {
    throw new Error(`load existing order_items failed: ${existingError.message}`);
  }
  const staleIds = (existingItems ?? []).map((row) => (row as { id: string }).id);

  if (lineItems.length === 0) {
    if (staleIds.length > 0) {
      const { error: deleteError } = await supabase.from("order_items").delete().in("id", staleIds);
      if (deleteError) throw new Error(`clear order_items failed: ${deleteError.message}`);
    }
    return;
  }

  const variantIds = lineItems
    .map((item) => toIdString(item.variant_id))
    .filter((id): id is string => id !== null);

  const variantLookup = new Map<string, string>();
  if (variantIds.length > 0) {
    const { data: variants, error } = await supabase
      .from("variants")
      .select("id, shopify_variant_id")
      .in("shopify_variant_id", variantIds);
    if (error) throw new Error(`variant lookup failed: ${error.message}`);
    for (const v of (variants ?? []) as { id: string; shopify_variant_id: string }[]) {
      variantLookup.set(v.shopify_variant_id, v.id);
    }
  }

  const rows = lineItems.map((item) => {
    const quantity = item.quantity ?? 1;
    const unitPrice = toNumber(item.price);
    return {
      order_id: orderId,
      variant_id:
        (item.variant_id && variantLookup.get(toIdString(item.variant_id) ?? "")) ?? null,
      title: item.title ?? null,
      sku: item.sku ?? null,
      quantity,
      unit_price: unitPrice,
      total: unitPrice !== null ? Math.round(unitPrice * quantity * 100) / 100 : null,
    };
  });

  const { error: insertError } = await supabase.from("order_items").insert(rows);
  if (insertError) {
    throw new Error(`insert order_items failed: ${insertError.message}`);
  }

  if (staleIds.length > 0) {
    const { error: deleteError } = await supabase.from("order_items").delete().in("id", staleIds);
    if (deleteError) {
      throw new Error(`clear stale order_items failed: ${deleteError.message}`);
    }
  }
}

/**
 * If the payload carries `cancelled_at` and the order isn't already
 * cancelled/refunded, applies the cancellation. Used by both
 * `orders/updated` (Shopify often reports cancellation this way) and
 * `orders/cancelled` (which carries the same fields).
 */
async function applyCancellationIfPresent(
  supabase: SupabaseClient,
  orderId: string,
  existing: ExistingOrder | null,
  order: ShopifyOrderPayload,
): Promise<void> {
  if (!order.cancelled_at) return;
  if (existing && (existing.status === "cancelled" || existing.status === "refunded")) {
    return;
  }

  const { error } = await supabase
    .from("orders")
    .update({ status: "cancelled", cancelled_reason: order.cancel_reason ?? null })
    .eq("id", orderId);
  if (error) throw new Error(`cancel order failed: ${error.message}`);

  await supabase.from("order_timeline").insert({
    order_id: orderId,
    event: "status_changed",
    detail: {
      from: existing?.status ?? "new",
      to: "cancelled",
      reason: order.cancel_reason ?? null,
    },
    actor: "webhook",
  });
}

/** Handler for the `orders/cancelled` topic. */
export async function handleOrderCancelled(
  order: ShopifyOrderPayload,
  supabase: SupabaseClient,
): Promise<void> {
  // orders/cancelled fires for orders that were already created — sync the
  // full payload (in case cancellation arrives before/without orders/updated)
  // and then apply the cancellation.
  await upsertOrderFromShopify(order, supabase);
}
