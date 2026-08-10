import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import { log, type MessageSendJob, type SyncQueueJob } from "@fabble/shared";

import { loadFulfillmentSettings } from "./config";
import { handleFulfillmentButtonReply, startVerification } from "./engine";
import { runFulfillmentAutomationSweep } from "./sweep";

/** Entry point for the `fulfillment-automation-start` job (see workers.ts). */
export async function runFulfillmentAutomationStart(
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob>,
  orderId: string,
  syncJobsQueue?: Queue<SyncQueueJob>,
): Promise<void> {
  const settings = await loadFulfillmentSettings(supabase);
  if (!settings.enabled) return;
  await startVerification({ supabase, messageSendQueue, syncJobsQueue, settings }, orderId);
}

/** Entry point for the `fulfillment-automation-sweep` repeatable job (see workers.ts). */
export async function runFulfillmentAutomationSweepJob(
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob>,
  syncJobsQueue?: Queue<SyncQueueJob>,
): Promise<void> {
  await runFulfillmentAutomationSweep(supabase, messageSendQueue, syncJobsQueue);
}

/**
 * Entry point called from the WhatsApp inbound handler when an inbound
 * message carries one of this workflow's button payloads (see
 * apps/worker/src/handlers/whatsapp/index.ts). Never throws — a malformed or
 * unexpected button reply must not fail the whole webhook delivery and cause
 * BullMQ to retry indefinitely (the underlying inbound message row has
 * already been safely stored by the time this runs).
 */
export async function handleFulfillmentButtonReplyEvent(
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob>,
  customerId: string,
  payload: string,
  syncJobsQueue?: Queue<SyncQueueJob>,
): Promise<void> {
  try {
    const settings = await loadFulfillmentSettings(supabase);
    await handleFulfillmentButtonReply(
      { supabase, messageSendQueue, syncJobsQueue, settings },
      customerId,
      payload,
    );
  } catch (err) {
    log("error", "worker.fulfillment-automation", "failed to handle button reply", {
      customerId,
      payload,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
