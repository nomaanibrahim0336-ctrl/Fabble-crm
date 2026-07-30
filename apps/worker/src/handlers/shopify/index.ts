import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AUTOMATION_JOB_OPTIONS,
  type AutomationQueueJob,
  type AutomationTriggerJob,
  type FulfillmentAutomationStartJob,
} from "@fabble/shared";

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
            // `|`, not `:` -- see apps/web/src/lib/queue.ts's enqueueAutomationTrigger.
            jobId: `${job.trigger}|${orderId}`,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log("error", "failed to enqueue order.created automation trigger", { orderId, error: message });
          // A log line alone made this the one unrecoverable failure in an
          // otherwise fully-backstopped pipeline: the webhook itself is
          // retried via webhook_events, but a Redis blip here dropped the
          // order.created trigger permanently, with nothing recording that
          // it was ever meant to fire. Persisting the failure to the
          // order's timeline makes it durable (survives the process),
          // visible (renders on the order detail page) and recoverable (a
          // reconciliation sweep can query for this event and re-enqueue).
          // Best-effort: if this insert also fails we are already in a
          // degraded state and must still not fail webhook processing.
          try {
            await supabase.from("order_timeline").insert({
              order_id: orderId,
              event: "automation_trigger_enqueue_failed",
              detail: { trigger: job.trigger, error: message },
              actor: "system:shopify-webhook",
            });
          } catch (timelineError) {
            log("error", "failed to record automation trigger enqueue failure", {
              orderId,
              error: timelineError instanceof Error ? timelineError.message : String(timelineError),
            });
          }
        }

        try {
          const fulfillmentJob: FulfillmentAutomationStartJob = { kind: "fulfillment-automation-start", orderId };
          await automationsQueue.add("fulfillment-automation-start", fulfillmentJob, {
            ...AUTOMATION_JOB_OPTIONS,
            jobId: `fulfillment-automation-start|${orderId}`,
          });
        } catch (error) {
          log("error", "failed to enqueue fulfillment-automation-start", {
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
