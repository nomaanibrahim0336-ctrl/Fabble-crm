import type { SupabaseClient } from "@supabase/supabase-js";

import { upsertCustomerFromShopify } from "./customers";
import { applyInventoryLevelFromShopify } from "./inventory";
import { logCheckout, applyFulfillmentUpdateFromShopify, handleAppUninstalled } from "./misc";
import { handleOrderCancelled, upsertOrderFromShopify } from "./orders";
import { upsertProductFromShopify } from "./products";
import { log } from "./util";

/**
 * Dispatches a Shopify webhook topic to its handler. Returns normally for
 * unknown topics (logged, treated as processed) so unsupported-but-harmless
 * topics don't end up in the dead-letter queue.
 */
export async function dispatchShopifyTopic(
  topic: string,
  payload: unknown,
  supabase: SupabaseClient,
): Promise<void> {
  switch (topic) {
    case "orders/create":
    case "orders/updated":
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await upsertOrderFromShopify(payload as any, supabase);
      return;
    case "orders/cancelled":
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await handleOrderCancelled(payload as any, supabase);
      return;
    case "customers/create":
    case "customers/update":
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await upsertCustomerFromShopify(payload as any, supabase);
      return;
    case "products/create":
    case "products/update":
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await upsertProductFromShopify(payload as any, supabase);
      return;
    case "inventory_levels/update":
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await applyInventoryLevelFromShopify(payload as any, supabase);
      return;
    case "checkouts/create":
    case "checkouts/update":
      logCheckout(payload);
      return;
    case "fulfillments/create":
    case "fulfillments/update":
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await applyFulfillmentUpdateFromShopify(payload as any, supabase);
      return;
    case "app/uninstalled":
      await handleAppUninstalled(supabase);
      return;
    default:
      log("warn", "unhandled shopify webhook topic, marking processed", { topic });
      return;
  }
}
