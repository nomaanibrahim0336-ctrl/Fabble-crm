import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AutomationQueueJob } from "@fabble/shared";

import { dispatchShopifyTopic } from "./shopify";
import { dispatchWhatsAppTopic } from "./whatsapp";

/**
 * Dispatches a `webhook-ingest` job by provider/topic. Unknown providers are
 * logged and treated as processed (no infinite retry) — `shopify` and
 * `whatsapp` are wired up so far; other providers (manychat, meta_ads,
 * couriers) are added in later steps.
 */
export async function dispatchWebhookEvent(
  provider: string,
  topic: string,
  payload: unknown,
  supabase: SupabaseClient,
  automationsQueue?: Queue<AutomationQueueJob>,
): Promise<void> {
  switch (provider) {
    case "shopify":
      await dispatchShopifyTopic(topic, payload, supabase, automationsQueue);
      return;
    case "whatsapp":
      await dispatchWhatsAppTopic(topic, payload, supabase);
      return;
    default:
      console.warn(
        JSON.stringify({
          at: "worker.handlers",
          level: "warn",
          message: "unhandled webhook provider, marking processed",
          provider,
          topic,
        }),
      );
      return;
  }
}
