import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import { log, type AutomationQueueJob, type MessageSendJob, type SyncQueueJob } from "@fabble/shared";

import { dispatchLeopardsTopic } from "./leopards";
import { dispatchPostExTopic } from "./postex";
import { dispatchShopifyTopic } from "./shopify";
import { dispatchWhatsAppTopic } from "./whatsapp";

/**
 * Dispatches a `webhook-ingest` job by provider/topic. Unknown providers are
 * logged and treated as processed (no infinite retry) — `shopify`,
 * `whatsapp` and `leopards` are wired up so far; other providers (manychat,
 * meta_ads) are added in later steps.
 */
export async function dispatchWebhookEvent(
  provider: string,
  topic: string,
  payload: unknown,
  supabase: SupabaseClient,
  automationsQueue?: Queue<AutomationQueueJob>,
  messageSendQueue?: Queue<MessageSendJob>,
  syncJobsQueue?: Queue<SyncQueueJob>,
): Promise<void> {
  switch (provider) {
    case "shopify":
      await dispatchShopifyTopic(topic, payload, supabase, automationsQueue);
      return;
    case "whatsapp":
      await dispatchWhatsAppTopic(topic, payload, supabase, messageSendQueue, syncJobsQueue);
      return;
    case "leopards":
      await dispatchLeopardsTopic(topic, payload, supabase, automationsQueue);
      return;
    case "postex":
      await dispatchPostExTopic(topic, payload, supabase, automationsQueue);
      return;
    default:
      log("warn", "worker.handlers", "unhandled webhook provider, marking processed", { provider, topic });
      return;
  }
}
