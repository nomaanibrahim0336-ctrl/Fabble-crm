import { NextResponse } from "next/server";
import {
  computeOrderTotals,
  normalizePhone,
  normalizeOrderShippingPhone,
  ORDER_CHANNELS,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  upsertCustomerByIdentity,
  validateDiscount,
  type OrderChannel,
  type OrderStatus,
  type PaymentMethod,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { applyOrderFilters } from "@/lib/query-filters";
import { enqueueAutomationTrigger, enqueueFulfillmentAutomationStart } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

/** Channels staff can pick when logging a manual DM/call order (spec 6.2). */
const MANUAL_ORDER_CHANNELS: readonly OrderChannel[] = ["instagram_dm", "whatsapp", "manual"];

interface OrderItemInput {
  variant_id: string;
  quantity: number;
}

export const dynamic = "force-dynamic";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/**
 * GET /api/orders — list orders with filters (spec 6.2 / 8).
 *
 * Query params: `status`, `channel`, `q` (search order number, shipping
 * name/phone), `page` (1-based), `pageSize`.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const channel = url.searchParams.get("channel");
  const q = url.searchParams.get("q")?.trim();
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(url.searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE)) || DEFAULT_PAGE_SIZE),
  );

  if (status && !ORDER_STATUSES.includes(status as OrderStatus)) {
    return apiError(400, "INVALID_STATUS", `Unknown order status: ${status}`);
  }
  if (channel && !ORDER_CHANNELS.includes(channel as OrderChannel)) {
    return apiError(400, "INVALID_CHANNEL", `Unknown order channel: ${channel}`);
  }

  const supabase = createClient();
  let query = supabase
    .from("orders")
    .select(
      "id, order_number, status, channel, payment_method, payment_status, total, shipping_name, shipping_phone, shipping_city, created_at",
      { count: "exact" },
    )
    .order("created_at", { ascending: false });

  // applyOrderFilters excludes deleted_at IS NOT NULL rows itself.
  query = applyOrderFilters(query, { status, channel, q });

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  query = query.range(from, to);

  const { data, error, count } = await query;
  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  return NextResponse.json({
    orders: data ?? [],
    total: count ?? 0,
    page,
    pageSize,
  });
}

/**
 * POST /api/orders — manual order creation (spec 6.2).
 *
 * Phone-first: resolves/creates the customer via `upsertCustomerByIdentity`,
 * looks up the chosen variants for title/SKU/price, computes
 * subtotal/total, and inserts the order + items at status `new`. If the
 * resolved customer is `cod_risk_score = 'blocked'`, returns 409
 * `BLOCKED_CUSTOMER` unless `override_blocked: true` is set.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return apiError(400, "INVALID_BODY", "Request body must be JSON.");

  const { phone, full_name, city, address, channel, payment_method, internal_notes, override_blocked } = body;
  if ("shipping_fee" in body && (typeof body.shipping_fee !== "number" || !Number.isFinite(body.shipping_fee) || body.shipping_fee < 0)) {
    return apiError(400, "INVALID_BODY", "'shipping_fee' must be a non-negative finite number.");
  }
  if ("discount" in body && (typeof body.discount !== "number" || !Number.isFinite(body.discount) || body.discount < 0)) {
    return apiError(400, "INVALID_BODY", "'discount' must be a non-negative finite number.");
  }
  // NOTE: the discount is re-validated against the real subtotal further
  // down, once line prices are resolved from the variants -- a discount
  // larger than the order value would otherwise produce a negative total
  // and, for a COD order, a negative collect-amount at the courier.
  const shippingFee = typeof body.shipping_fee === "number" ? body.shipping_fee : 0;
  const discount = typeof body.discount === "number" ? body.discount : 0;
  const items = body.items;

  if (typeof phone !== "string" || !phone.trim()) {
    return apiError(400, "INVALID_BODY", "'phone' is required.");
  }
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) {
    return apiError(400, "INVALID_PHONE", "Enter a valid Pakistani mobile number.");
  }
  const shippingPhoneLocal = normalizeOrderShippingPhone(phone);
  if (!shippingPhoneLocal) {
    return apiError(400, "INVALID_PHONE", "Enter a valid Pakistani mobile number.");
  }
  if (!MANUAL_ORDER_CHANNELS.includes(channel as OrderChannel)) {
    return apiError(400, "INVALID_BODY", `'channel' must be one of: ${MANUAL_ORDER_CHANNELS.join(", ")}.`);
  }
  const paymentMethod: PaymentMethod = PAYMENT_METHODS.includes(payment_method as PaymentMethod)
    ? (payment_method as PaymentMethod)
    : "cod";
  if (!Array.isArray(items) || items.length === 0) {
    return apiError(400, "INVALID_BODY", "'items' must be a non-empty array.");
  }
  const itemInputs: OrderItemInput[] = [];
  for (const item of items as unknown[]) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof (item as Record<string, unknown>).variant_id !== "string" ||
      typeof (item as Record<string, unknown>).quantity !== "number" ||
      !Number.isInteger((item as Record<string, unknown>).quantity as number) ||
      ((item as Record<string, unknown>).quantity as number) <= 0
    ) {
      return apiError(400, "INVALID_BODY", "Each item needs a 'variant_id' and a positive integer 'quantity'.");
    }
    itemInputs.push(item as unknown as OrderItemInput);
  }

  const supabase = createClient();

  const variantIds = itemInputs.map((item) => item.variant_id);
  const { data: variants, error: variantError } = await supabase
    .from("variants")
    .select("id, sku, option1, option2, price, products(title)")
    .in("id", variantIds);
  if (variantError) return apiError(500, "DB_ERROR", variantError.message);

  const variantById = new Map((variants ?? []).map((v) => [v.id, v as unknown as Record<string, unknown>]));
  for (const item of itemInputs) {
    if (!variantById.has(item.variant_id)) {
      return apiError(400, "INVALID_BODY", `Unknown variant: ${item.variant_id}`);
    }
  }

  let customerId: string;
  try {
    customerId = await upsertCustomerByIdentity(supabase, {
      phone: normalizedPhone,
      full_name: typeof full_name === "string" && full_name.trim() ? full_name.trim() : null,
      city: typeof city === "string" && city.trim() ? city.trim() : null,
      address: typeof address === "string" && address.trim() ? address.trim() : null,
      source: channel as string,
    });
  } catch (err) {
    return apiError(500, "DB_ERROR", err instanceof Error ? err.message : "Failed to resolve customer.");
  }

  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id, full_name, cod_risk_score")
    .eq("id", customerId)
    .maybeSingle();
  if (customerError) return apiError(500, "DB_ERROR", customerError.message);

  if (customer?.cod_risk_score === "blocked" && override_blocked !== true) {
    return apiError(
      409,
      "BLOCKED_CUSTOMER",
      `${customer.full_name ?? "This customer"} is flagged as a blocked COD risk. Confirm to proceed anyway.`,
    );
  }

  const orderItems = itemInputs.map((item) => {
    const variant = variantById.get(item.variant_id)!;
    const unitPrice = typeof variant.price === "number" ? variant.price : Number(variant.price ?? 0);
    const product = variant.products as { title: string | null } | null;
    const parts = [variant.option1, variant.option2].filter(Boolean);
    const title = [product?.title, parts.length > 0 ? parts.join(" / ") : null].filter(Boolean).join(" — ");
    return {
      variant_id: item.variant_id,
      title: title || (variant.sku as string | null) || "Item",
      sku: variant.sku as string | null,
      quantity: item.quantity,
      unit_price: unitPrice,
      total: Math.round(unitPrice * item.quantity * 100) / 100,
    };
  });
  const totals = computeOrderTotals({
    lineTotals: orderItems.map((item) => item.total),
    shippingFee,
    discount,
  });
  const discountError = validateDiscount(discount, totals.subtotal, shippingFee);
  if (discountError) return apiError(400, "INVALID_BODY", discountError);
  const { subtotal, total } = totals;

  const { data: orderNumberResult, error: orderNumberError } = await supabase.rpc<string>("generate_order_number");
  if (orderNumberError) return apiError(500, "DB_ERROR", orderNumberError.message);

  const { data: order, error: insertError } = await supabase
    .from("orders")
    .insert({
      order_number: orderNumberResult,
      customer_id: customerId,
      channel,
      status: "new",
      payment_method: paymentMethod,
      payment_status: "pending",
      subtotal,
      shipping_fee: shippingFee,
      discount,
      total,
      shipping_name: (typeof full_name === "string" && full_name.trim()) || customer?.full_name || null,
      shipping_phone: shippingPhoneLocal,
      shipping_address: typeof address === "string" && address.trim() ? address.trim() : null,
      shipping_city: typeof city === "string" && city.trim() ? city.trim() : null,
      internal_notes: typeof internal_notes === "string" && internal_notes.trim() ? internal_notes.trim() : null,
    })
    .select("*")
    .single();
  if (insertError) return apiError(500, "DB_ERROR", insertError.message);

  const { error: itemsError } = await supabase
    .from("order_items")
    .insert(orderItems.map((item) => ({ ...item, order_id: order.id })));
  if (itemsError) return apiError(500, "DB_ERROR", itemsError.message);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "order_created",
    detail: { channel, source: "manual_entry" },
    actor: `user:${check.auth.user.id}`,
  });

  await enqueueAutomationTrigger({ trigger: "order.created", entityId: order.id });
  await enqueueFulfillmentAutomationStart(order.id);

  return NextResponse.json({ order }, { status: 201 });
}
