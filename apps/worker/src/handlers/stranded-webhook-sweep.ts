import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import {
  log,
  STRANDED_WEBHOOK_SWEEP_STALE_AFTER_MS,
  WEBHOOK_INGEST_JOB_OPTIONS,
  webhookIngestJobName,
  type WebhookIngestJob,
} from "@fabble/shared";

/**
 * Re-enqueues `webhook_events` rows stranded at `status = 'received'` --
 * durably stored by the receiving route, but never successfully placed on
 * the `webhook-ingest` queue (the receiver returns 500 on a failed enqueue
 * so the provider retries, but nothing re-enqueues if that retry never
 * comes, or the provider gives up first).
 *
 * Rows younger than {@link STRANDED_WEBHOOK_SWEEP_STALE_AFTER_MS} are left
 * alone -- they're still within the receiver's normal store-then-enqueue
 * window, not actually stuck.
 *
 * Re-enqueues with `jobId = webhook_events.id`, the same key the original
 * receiver uses (`enqueueWebhookIngestJob`'s default). BullMQ dedupes on
 * jobId: if a job with that id is already queued/active/delayed, this is a
 * no-op; if it was never created (the stranded case) or already completed
 * (a genuinely-processed row, filtered out by the `status='received'`
 * predicate below), a fresh job is added.
 */
export async function runStrandedWebhookSweep(
  supabase: SupabaseClient,
  webhookIngestQueue: Queue<WebhookIngestJob>,
): Promise<void> {
  const staleCutoff = new Date(Date.now() - STRANDED_WEBHOOK_SWEEP_STALE_AFTER_MS).toISOString();

  const { data: stranded, error } = await supabase
    .from("webhook_events")
    .select("id, provider, topic")
    .eq("status", "received")
    .lt("created_at", staleCutoff)
    .returns<{ id: string; provider: string; topic: string | null }[]>();
  if (error) {
    throw new Error(`load stranded webhook_events failed: ${error.message}`);
  }
  if (!stranded || stranded.length === 0) {
    log("info", "worker.stranded-webhook-sweep", "sweep complete", { found: 0 });
    return;
  }

  let reenqueued = 0;
  for (const row of stranded) {
    const job: WebhookIngestJob = { webhookEventId: row.id, provider: row.provider, topic: row.topic ?? "" };
    try {
      await webhookIngestQueue.add(webhookIngestJobName(row.provider, row.topic ?? ""), job, {
        ...WEBHOOK_INGEST_JOB_OPTIONS,
        jobId: row.id,
      });
      reenqueued += 1;
    } catch (err) {
      log("error", "worker.stranded-webhook-sweep", "re-enqueue failed", {
        webhookEventId: row.id,
        provider: row.provider,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  log("info", "worker.stranded-webhook-sweep", "sweep complete", { found: stranded.length, reenqueued });
}
