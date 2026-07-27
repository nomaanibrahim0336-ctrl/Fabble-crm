import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizePhone, normalizeOrderShippingPhone, upsertCustomerByIdentity } from "@fabble/shared";

import { apiError } from "@/lib/api-auth";
import { getConnectedManyChatCredentials, verifyManyChatSecret } from "@/lib/manychat/client";
import { enqueueAutomationTrigger } from "@/lib/queue";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const RATE_LIMIT = { limit: 60, windowSeconds: 10 };

/** Postgres unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = "23505";

// ManyChat's "External Request" action retries the same checkout on any
// non-2xx response or timeout, with no provider-issued delivery id to dedupe
// on (unlike Shopify's X-Shopify-Webhook-Id). Bucketing the content hash into
// a short window collapses those retries onto one order while still letting
// the same customer place a genuinely new order for the same items later.
const DEDUPE_WINDOW_MS = 5 * 60 * 1000;

function buildDedupeKey(input: {
  subscriberId: string | null;
  phone: string;
  items: unknown;
  shippingAddress: string | null;
  shippingCity: string | null;
  notes: string | null;
}): string {
  const contentHash = createHash("sha256")
    .update(
      JSON.stringify({
        subscriberId: input.subscriberId,
        phone: input.phone,
        items: input.items,
        shippingAddress: input.shippingAddress,
        shippingCity: input.shippingCity,
        notes: input.notes,
      }),
    )
    .digest("hex");
  const windowBucket = Math.floor(Date.now() / DEDUPE_WINDOW_MS);
  return `manychat:${contentHash}:${windowBucket}`;
}

const itemSchema = z.strictObject({
  title: z.string().trim().min(1, "Each item needs a 'title'."),
  quantity: z.number().int().positive(),
  unit_price: z.number().nonnegative(),
  sku: z.string().trim().min(1).nullish(),
});

const orderSchema = z.strictObject({
  phone: z.string().trim().min(1, "'phone' is required."),
  full_name: z.string().trim().min(1).nullish(),
  manychat_subscriber_id: z.union([z.string(), z.number()]).nullish(),
  items: z.array(itemSchema).min(1, "'items' must be a non-empty array."),
  shipping_address: z.string().trim().min(1).nullish(),
  shipping_city: z.string().trim().min(1).nullish(),
  notes: z.string().trim().min(1).nullish(),
});

/**
 * POST /api/inbound/manychat/order — ManyChat External Request action (spec
 * 5.4): a DM order flow completes, the Hub upserts the customer (phone is
 * the master identity key) and creates a draft order (channel
 * `instagram_dm`, status `new`) for staff to confirm and fulfil.
 *
 * Order items come directly from the flow (title/quantity/unit_price) since
 * DM-flow products aren't necessarily in the catalog by variant id.
 *
 * Secured with the per-integration `X-Hub-Secret` header — never session
 * auth, since ManyChat has no user session.
 */
export async function POST(request: Request) {
  const rateLimit = await checkRateLimit("inbound:manychat-order", getClientIp(request), RATE_LIMIT.limit, RATE_LIMIT.windowSeconds);
  if (!rateLimit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests.");
  }

  const supabase = createAdminClient();

  const credentials = await getConnectedManyChatCredentials(supabase);
  if (!credentials || !verifyManyChatSecret(request.headers.get("x-hub-secret"), credentials.webhook_secret)) {
    return apiError(401, "UNAUTHORIZED", "Missing or invalid X-Hub-Secret header.");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = orderSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  }

  const normalizedPhone = normalizePhone(parsed.data.phone);
  if (!normalizedPhone) {
    return apiError(400, "INVALID_PHONE", "Enter a valid Pakistani mobile number.");
  }

  const subscriberId =
    parsed.data.manychat_subscriber_id != null ? String(parsed.data.manychat_subscriber_id) : null;

  let customerId: string;
  try {
    customerId = await upsertCustomerByIdentity(supabase, {
      phone: normalizedPhone,
      full_name: parsed.data.full_name ?? null,
      address: parsed.data.shipping_address ?? null,
      city: parsed.data.shipping_city ?? null,
      manychat_subscriber_id: subscriberId,
      source: "manychat",
    });
  } catch (error) {
    return apiError(400, "INVALID_PHONE", error instanceof Error ? error.message : "Could not resolve the customer.");
  }

  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("full_name")
    .eq("id", customerId)
    .maybeSingle<{ full_name: string | null }>();
  if (customerError) return apiError(500, "DB_ERROR", customerError.message);

  const orderItems = parsed.data.items.map((item) => ({
    title: item.title,
    sku: item.sku ?? null,
    quantity: item.quantity,
    unit_price: item.unit_price,
    total: Math.round(item.unit_price * item.quantity * 100) / 100,
  }));
  const subtotal = Math.round(orderItems.reduce((sum, item) => sum + item.total, 0) * 100) / 100;

  const dedupeKey = buildDedupeKey({
    subscriberId,
    phone: normalizedPhone,
    items: parsed.data.items,
    shippingAddress: parsed.data.shipping_address ?? null,
    shippingCity: parsed.data.shipping_city ?? null,
    notes: parsed.data.notes ?? null,
  });

  // Idempotency (spec 9.3 pattern, applied here since ManyChat carries no
  // provider delivery id): a prior delivery of this same checkout already
  // created the order — return it rather than creating a duplicate.
  const { data: existingOrder, error: existingOrderError } = await supabase
    .from("orders")
    .select("*")
    .eq("source_dedupe_key", dedupeKey)
    .maybeSingle();
  if (existingOrderError) return apiError(500, "DB_ERROR", existingOrderError.message);
  if (existingOrder) {
    return NextResponse.json({ order: existingOrder, duplicate: true }, { status: 200 });
  }

  const { data: orderNumberResult, error: orderNumberError } = await supabase.rpc<string>("generate_order_number");
  if (orderNumberError) return apiError(500, "DB_ERROR", orderNumberError.message);

  const { data: order, error: insertError } = await supabase
    .from("orders")
    .insert({
      order_number: orderNumberResult,
      customer_id: customerId,
      channel: "instagram_dm",
      status: "new",
      payment_method: "cod",
      payment_status: "pending",
      subtotal,
      shipping_fee: 0,
      discount: 0,
      total: subtotal,
      shipping_name: parsed.data.full_name ?? customer?.full_name ?? null,
      shipping_phone: normalizeOrderShippingPhone(parsed.data.phone),
      shipping_address: parsed.data.shipping_address ?? null,
      shipping_city: parsed.data.shipping_city ?? null,
      internal_notes: parsed.data.notes ?? null,
      source_dedupe_key: dedupeKey,
    })
    .select("*")
    .single();
  if (insertError) {
    // Two near-simultaneous retries both passed the pre-check above — the
    // unique index is the real guard; recover by returning the row the
    // other request just created instead of erroring.
    if (insertError.code === UNIQUE_VIOLATION) {
      const { data: raceWinner } = await supabase
        .from("orders")
        .select("*")
        .eq("source_dedupe_key", dedupeKey)
        .maybeSingle();
      if (raceWinner) {
        return NextResponse.json({ order: raceWinner, duplicate: true }, { status: 200 });
      }
    }
    return apiError(500, "DB_ERROR", insertError.message);
  }

  const { error: itemsError } = await supabase
    .from("order_items")
    .insert(orderItems.map((item) => ({ ...item, order_id: order.id, variant_id: null })));
  if (itemsError) return apiError(500, "DB_ERROR", itemsError.message);

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "order_created",
    detail: { channel: "instagram_dm", source: "manychat" },
    actor: "system:manychat",
  });

  await enqueueAutomationTrigger({ trigger: "order.created", entityId: order.id });

  return NextResponse.json({ order }, { status: 201 });
}
