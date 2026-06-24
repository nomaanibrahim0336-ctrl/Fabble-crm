import { Worker, type Job, type Processor, type Queue } from "bullmq";
import type IORedis from "ioredis";
import {
  QUEUE_NAMES,
  SYNC_JOB_OPTIONS,
  syncJobName,
  webhookIngestBackoffDelay,
  type AutomationQueueJob,
  type MessageSendJob,
  type QueueName,
  type SyncJob,
  type SyncQueueJob,
  type WebhookIngestJob,
} from "@fabble/shared";

import { createProcessAutomationJob } from "./handlers/automations";
import { dispatchWebhookEvent } from "./handlers";
import { createProcessMessageSend } from "./handlers/message-send";
import { runMetaInsightsSync, runMetaTokenRefresh } from "./handlers/meta/sync";
import { runShopifySync } from "./handlers/shopify/backfill";
import { getServiceClient } from "./supabase";

/** Providers with a worker-side `sync-jobs` handler (spec 5C / 5.2). */
const SYNC_CAPABLE_PROVIDERS = ["shopify"] as const;

/** Providers scanned by the Meta insights / token-refresh repeatable jobs (spec 5.2). */
const META_ADS_PROVIDER = "meta_ads" as const;

interface ConnectedIntegrationRow {
  id: string;
  provider: string;
}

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
function createProcessWebhookIngest(
  automationsQueue: Queue<AutomationQueueJob>,
): Processor<WebhookIngestJob> {
  return async (job) => {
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
      await dispatchWebhookEvent(event.provider, event.topic ?? "", event.payload, supabase, automationsQueue);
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
}

/**
 * Builds the `sync-jobs` processor (spec 5C / 13.2). Handles two job shapes:
 *
 * - {@link RECONCILE_SCAN_JOB_NAME} (a nightly repeatable job, no
 *   `integrationId`): scans `integrations` for every connected,
 *   sync-capable provider and enqueues a `reconcile` job for each.
 * - `SyncJob` (`{ provider, integrationId, mode }`): loads that provider's
 *   credentials and runs either the one-time `backfill` (products,
 *   customers, last 90 days of orders, inventory) or `reconcile`
 *   (recently-updated orders + inventory) — the backstop for missed
 *   webhooks.
 */
function createProcessSyncJob(syncJobsQueue: Queue<SyncQueueJob>): Processor<SyncQueueJob> {
  return async (job) => {
    const data = job.data;

    if ((data as { kind?: string }).kind === "reconcile-scan") {
      const supabase = getServiceClient();
      const { data: rows, error } = await supabase
        .from("integrations")
        .select("id, provider")
        .eq("status", "connected")
        .in("provider", SYNC_CAPABLE_PROVIDERS)
        .returns<ConnectedIntegrationRow[]>();
      if (error) {
        throw new Error(`load connected integrations failed: ${error.message}`);
      }
      for (const row of rows ?? []) {
        await syncJobsQueue.add(
          syncJobName(row.provider, "reconcile"),
          { provider: row.provider, integrationId: row.id, mode: "reconcile" },
          SYNC_JOB_OPTIONS,
        );
      }
      console.log(
        JSON.stringify({
          at: "worker.sync-jobs",
          level: "info",
          message: "reconcile scan enqueued jobs",
          count: rows?.length ?? 0,
        }),
      );
      return;
    }

    if (
      (data as { kind?: string }).kind === "meta-insights-scan" ||
      (data as { kind?: string }).kind === "meta-token-refresh-scan"
    ) {
      const kind = (data as { kind: string }).kind;
      const mode: SyncJob["mode"] = kind === "meta-insights-scan" ? "insights-sync" : "token-refresh";

      const supabase = getServiceClient();
      const { data: rows, error } = await supabase
        .from("integrations")
        .select("id, provider")
        .eq("status", "connected")
        .eq("provider", META_ADS_PROVIDER)
        .returns<ConnectedIntegrationRow[]>();
      if (error) {
        throw new Error(`load connected meta_ads integrations failed: ${error.message}`);
      }
      for (const row of rows ?? []) {
        await syncJobsQueue.add(
          syncJobName(row.provider, mode),
          { provider: row.provider, integrationId: row.id, mode },
          SYNC_JOB_OPTIONS,
        );
      }
      console.log(
        JSON.stringify({
          at: "worker.sync-jobs",
          level: "info",
          message: `${kind} enqueued jobs`,
          count: rows?.length ?? 0,
        }),
      );
      return;
    }

    const supabase = getServiceClient();
    const { provider, integrationId, mode } = data as SyncJob;

    switch (provider) {
      case "shopify":
        if (mode === "backfill" || mode === "reconcile") {
          await runShopifySync(supabase, integrationId, mode);
        } else {
          console.warn(
            JSON.stringify({
              at: "worker.sync-jobs",
              level: "warn",
              message: "unhandled shopify sync mode, marking processed",
              mode,
            }),
          );
        }
        return;
      case "meta_ads":
        if (mode === "insights-sync") {
          await runMetaInsightsSync(supabase, integrationId);
        } else if (mode === "token-refresh") {
          await runMetaTokenRefresh(supabase, integrationId);
        } else {
          console.warn(
            JSON.stringify({
              at: "worker.sync-jobs",
              level: "warn",
              message: "unhandled meta_ads sync mode, marking processed",
              mode,
            }),
          );
        }
        return;
      default:
        console.warn(
          JSON.stringify({
            at: "worker.sync-jobs",
            level: "warn",
            message: "unhandled sync-jobs provider, marking processed",
            provider,
            mode,
          }),
        );
        return;
    }
  };
}

/**
 * Stub processor for queues not yet implemented (courier-tracking-poll).
 * Real processing logic lands in a later step.
 */
function stubProcessor(queueName: QueueName) {
  return async (job: Job): Promise<void> => {
    console.log(
      `[${queueName}] received job ${job.id ?? "?"} (${job.name}) - stub processor, no-op`,
    );
  };
}

export function registerWorkers(
  connection: IORedis,
  syncJobsQueue: Queue<SyncQueueJob>,
  automationsQueue: Queue<AutomationQueueJob>,
  messageSendQueue: Queue<MessageSendJob>,
): Worker[] {
  const webhookIngestWorker = new Worker(QUEUE_NAMES.WEBHOOK_INGEST, createProcessWebhookIngest(automationsQueue), {
    connection,
    // Only this queue's jobs use WEBHOOK_INGEST_BACKOFF_TYPE (set in
    // WEBHOOK_INGEST_JOB_OPTIONS by the webhook receiver), so the strategy
    // can apply the schedule unconditionally.
    settings: {
      backoffStrategy: (attemptsMade) => webhookIngestBackoffDelay(attemptsMade),
    },
  });

  const syncJobsWorker = new Worker(QUEUE_NAMES.SYNC_JOBS, createProcessSyncJob(syncJobsQueue), {
    connection,
  });

  const automationsWorker = new Worker(
    QUEUE_NAMES.AUTOMATIONS,
    createProcessAutomationJob(automationsQueue, messageSendQueue),
    { connection },
  );

  const messageSendWorker = new Worker(QUEUE_NAMES.MESSAGE_SEND, createProcessMessageSend(), {
    connection,
  });

  const stubQueueNames: QueueName[] = [QUEUE_NAMES.COURIER_TRACKING_POLL];

  const workers = [
    webhookIngestWorker,
    syncJobsWorker,
    automationsWorker,
    messageSendWorker,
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
