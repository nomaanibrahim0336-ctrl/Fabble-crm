import { Worker, type Job, type Processor } from "bullmq";
import type IORedis from "ioredis";
import {
  QUEUE_NAMES,
  webhookIngestBackoffDelay,
  type QueueName,
  type WebhookIngestJob,
} from "@fabble/shared";

import { dispatchWebhookEvent } from "./handlers";
import { getServiceClient } from "./supabase";

interface WebhookEventRow {
  id: string;
  provider: string;
  topic: string | null;
  payload: unknown;
  status: string;
}

/**
 * Processes a single `webhook-ingest` job (spec 9.3 / 10): loads the raw
 * `webhook_events` row, dispatches it to the provider/topic handler, and
 * records the outcome. Already-processed events are skipped (idempotent —
 * BullMQ may redeliver, and the receiver may also self-heal duplicates onto
 * the same job id).
 */
const processWebhookIngest: Processor<WebhookIngestJob> = async (job) => {
  const supabase = getServiceClient();
  const { webhookEventId } = job.data;

  const { data: event, error: loadError } = await supabase
    .from("webhook_events")
    .select("id, provider, topic, payload, status")
    .eq("id", webhookEventId)
    .maybeSingle<WebhookEventRow>();
  if (loadError) {
    throw new Error(`load webhook_events row failed: ${loadError.message}`);
  }
  if (!event) {
    console.warn(
      JSON.stringify({
        at: "worker.webhook-ingest",
        level: "warn",
        message: "webhook_events row not found, skipping",
        webhookEventId,
      }),
    );
    return;
  }
  if (event.status === "processed") {
    return;
  }

  await supabase
    .from("webhook_events")
    .update({ status: "processing", error: null })
    .eq("id", event.id);

  try {
    await dispatchWebhookEvent(event.provider, event.topic ?? "", event.payload, supabase);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await supabase
      .from("webhook_events")
      .update({ status: "failed", error: message })
      .eq("id", event.id);
    throw error;
  }

  await supabase
    .from("webhook_events")
    .update({ status: "processed", processed_at: new Date().toISOString(), error: null })
    .eq("id", event.id);
};

/**
 * Stub processors for queues not yet implemented (sync-jobs, message-send,
 * courier-tracking-poll). Real processing logic lands in later steps.
 */
function stubProcessor(queueName: QueueName) {
  return async (job: Job): Promise<void> => {
    console.log(
      `[${queueName}] received job ${job.id ?? "?"} (${job.name}) - stub processor, no-op`,
    );
  };
}

export function registerWorkers(connection: IORedis): Worker[] {
  const webhookIngestWorker = new Worker(QUEUE_NAMES.WEBHOOK_INGEST, processWebhookIngest, {
    connection,
    // Only this queue's jobs use WEBHOOK_INGEST_BACKOFF_TYPE (set in
    // WEBHOOK_INGEST_JOB_OPTIONS by the webhook receiver), so the strategy
    // can apply the schedule unconditionally.
    settings: {
      backoffStrategy: (attemptsMade) => webhookIngestBackoffDelay(attemptsMade),
    },
  });

  const stubQueueNames: QueueName[] = [
    QUEUE_NAMES.SYNC_JOBS,
    QUEUE_NAMES.MESSAGE_SEND,
    QUEUE_NAMES.COURIER_TRACKING_POLL,
  ];

  const workers = [
    webhookIngestWorker,
    ...stubQueueNames.map(
      (queueName) =>
        new Worker(queueName, stubProcessor(queueName), {
          connection,
        }),
    ),
  ];

  for (const worker of workers) {
    worker.on("ready", () => {
      console.log(`[${worker.name}] worker ready`);
    });
    worker.on("failed", (job, err) => {
      console.error(`[${worker.name}] job ${job?.id ?? "?"} failed:`, err);
    });
  }

  return workers;
}
