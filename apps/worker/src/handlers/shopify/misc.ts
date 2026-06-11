import type { SupabaseClient } from "@supabase/supabase-js";

import { log, toIdString, type ShopifyFulfillmentPayload } from "./util";

/**
 * Handler for `checkouts/create` and `checkouts/update`. Abandoned-checkout
 * recovery is a later-phase feature (spec marketing automation) — for now
 * we just log receipt so the topic isn't dead-lettered as "unhandled".
 */
export function logCheckout(payload: unknown): void {
  const checkout = payload as { id?: number | string; email?: string | null };
  log("info", "checkout webhook received (no-op)", {
    shopifyCheckoutId: toIdString(checkout?.id),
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
