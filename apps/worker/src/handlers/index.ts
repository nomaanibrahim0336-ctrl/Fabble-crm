import type { SupabaseClient } from "@supabase/supabase-js";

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
): Promise<void> {
  switch (provider) {
    case "shopify":
      await dispatchShopifyTopic(topic, payload, supabase);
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
