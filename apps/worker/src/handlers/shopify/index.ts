import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AUTOMATION_JOB_OPTIONS, type AutomationQueueJob, type AutomationTriggerJob } from "@fabble/shared";

import { upsertCustomerFromShopify } from "./customers";
import { applyInventoryLevelFromShopify } from "./inventory";
import { upsertCheckoutFromShopify, applyFulfillmentUpdateFromShopify, handleAppUninstalled } from "./misc";
import { handleOrderCancelled, upsertOrderFromShopify } from "./orders";
import { upsertProductFromShopify } from "./products";
import { log } from "./util";

/**
 * Dispatches a Shopify webhook topic to its handler. Returns normally for
 * unknown topics (logged, treated as processed) so unsupported-but-harmless
 * topics don't end up in the dead-letter queue.
 *
 * `automationsQueue` is used to fire `order.created` (spec 6.8) when a new
 * order arrives via `orders/create`/`orders/updated` — a Redis hiccup here
 * must never fail webhook processing, so enqueue errors are logged only.
 */
export async function dispatchShopifyTopic(
  topic: string,
  payload: unknown,
  supabase: SupabaseClient,
  automationsQueue?: Queue<AutomationQueueJob>,
): Promise<void> {
  switch (topic) {
    case "orders/create":
    case "orders/updated": {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { orderId, isNew } = await upsertOrderFromShopify(payload as any, supabase);
      if (isNew && automationsQueue) {
        const job: AutomationTriggerJob = { trigger: "order.created", entityId: orderId };
        try {
          await automationsQueue.add(job.trigger, job, {
            ...AUTOMATION_JOB_OPTIONS,
            jobId: `${job.trigger}:${orderId}`,
          });
        } catch (error) {
          log("error", "failed to enqueue order.created automation trigger", {
            orderId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return;
    }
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
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await upsertCheckoutFromShopify(payload as any, supabase);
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
