import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhone } from "@fabble/shared";

import {
  errMsg,
  log,
  maskPhone,
  parseAttribution,
  pickCustomerPhone,
  toIdString,
  toNumber,
  type ShopifyCheckoutPayload,
  type ShopifyFulfillmentPayload,
  type ShopifyOrderPayload,
} from "./util";

/**
 * Handler for `checkouts/create` and `checkouts/update` (spec 5.6 #3):
 * upserts the checkout into `public.checkouts`, which the
 * `cart-abandoned-scan` job later scans for abandoned-cart recovery.
 * Shopify sets `completed_at` once the checkout converts to an order, so no
 * cross-reference against `orders` is needed to detect conversion.
 */
export async function upsertCheckoutFromShopify(
  checkout: ShopifyCheckoutPayload,
  supabase: SupabaseClient,
): Promise<void> {
  const shopifyCheckoutId = toIdString(checkout.id);
  if (!shopifyCheckoutId) {
    log("warn", "checkouts webhook missing id, skipping");
    return;
  }

  const rawPhone =
    checkout.phone ?? (checkout.customer ? pickCustomerPhone(checkout.customer) : null) ??
    checkout.shipping_address?.phone ?? null;
  const phone = rawPhone ? normalizePhone(rawPhone) : null;

  let customerId: string | null = null;
  if (phone) {
    const { data, error } = await supabase
      .from("customers")
      .select("id")
      .eq("phone", phone)
      .maybeSingle<{ id: string }>();
    if (error) {
      log("warn", "checkout customer lookup failed", { shopifyCheckoutId, error: errMsg(error) });
    } else {
      customerId = data?.id ?? null;
    }
  }

  const { error } = await supabase.from("checkouts").upsert(
    {
      shopify_checkout_id: shopifyCheckoutId,
      cart_token: checkout.cart_token ?? null,
      email: checkout.email ?? null,
      phone,
      customer_id: customerId,
      total: toNumber(checkout.total_price),
      currency: checkout.currency ?? null,
      line_items: checkout.line_items ?? [],
      abandoned_checkout_url: checkout.abandoned_checkout_url ?? null,
      attribution: parseAttribution(checkout as unknown as ShopifyOrderPayload),
      shopify_created_at: checkout.created_at ?? null,
      shopify_updated_at: checkout.updated_at ?? null,
      completed_at: checkout.completed_at ?? null,
    },
    { onConflict: "shopify_checkout_id" },
  );
  if (error) {
    throw new Error(`upsert checkouts failed: ${error.message}`);
  }

  log("info", "checkout synced", {
    shopifyCheckoutId,
    phone: maskPhone(phone),
    completed: !!checkout.completed_at,
  });
}

/**
 * Handler for `fulfillments/update`. Records a timeline entry on the
 * matching order if it has been synced; if the order isn't found yet
 * (fulfillment webhook arriving ahead of the order webhook), log and skip.
 */
export async function applyFulfillmentUpdateFromShopify(
  fulfillment: ShopifyFulfillmentPayload,
  supabase: SupabaseClient,
): Promise<void> {
  const shopifyOrderId = toIdString(fulfillment.order_id);
  if (!shopifyOrderId) {
    log("warn", "fulfillments/update: payload missing order_id, skipping");
    return;
  }

  const { data: order, error } = await supabase
    .from("orders")
    .select("id")
    .eq("shopify_order_id", shopifyOrderId)
    .maybeSingle<{ id: string }>();
  if (error) {
    throw new Error(`order lookup failed: ${error.message}`);
  }
  if (!order) {
    log("warn", "fulfillments/update: no order for shopify_order_id, skipping", {
      shopifyOrderId,
    });
    return;
  }

  const { error: insertError } = await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "fulfillment_updated",
    detail: {
      status: fulfillment.status ?? null,
      tracking_number: fulfillment.tracking_number ?? null,
      tracking_company: fulfillment.tracking_company ?? null,
    },
    actor: "webhook",
  });
  if (insertError) {
    throw new Error(`insert order_timeline failed: ${insertError.message}`);
  }

  log("info", "fulfillment update recorded", {
    orderId: order.id,
    shopifyOrderId,
    status: fulfillment.status ?? null,
  });
}

/**
 * Handler for `app/uninstalled`. Marks the Shopify integration as
 * disconnected so the UI surfaces a reconnect prompt and scheduled syncs
 * stop attempting to use the now-revoked token.
 */
export async function handleAppUninstalled(supabase: SupabaseClient): Promise<void> {
  const { error } = await supabase
    .from("integrations")
    .update({ status: "disconnected", last_error: "Shopify app uninstalled" })
    .eq("provider", "shopify");
  if (error) {
    throw new Error(`mark integration disconnected failed: ${error.message}`);
  }

  log("info", "shopify integration marked disconnected (app uninstalled)");
}
