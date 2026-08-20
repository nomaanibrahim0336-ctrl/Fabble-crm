import { Worker, type Processor, type Queue } from "bullmq";
import type IORedis from "ioredis";
import * as Sentry from "@sentry/node";
import {
  BULLMQ_WORKER_OPTIONS,
  COURIER_TRACKING_POLL_JOB_NAME,
  createTraceId,
  log,
  QUEUE_NAMES,
  SYNC_JOB_OPTIONS,
  syncJobName,
  webhookIngestBackoffDelay,
  type AutomationQueueJob,
  type MessageSendJob,
  type SyncJob,
  type SyncQueueJob,
  type WebhookIngestJob,
} from "@fabble/shared";

import { createProcessAutomationJob } from "./handlers/automations";
import { runBookingReconciliation } from "./handlers/booking-reconciliation";
import { dispatchWebhookEvent } from "./handlers";
import { runCourierTrackingPoll } from "./handlers/courier-tracking-poll";
import { loadAutomationClockSettings } from "./handlers/automations/clock-schedulers";
import { createProcessMessageSend } from "./handlers/message-send";
import { runMetaInsightsSync, runMetaTokenRefresh } from "./handlers/meta/sync";
import { runPurgeDeletedOrders } from "./handlers/purge-deleted-orders";
import { runShopifySync } from "./handlers/shopify/backfill";
import {
  runInboxSync,
  runShopifyWebhookCatchUp,
  runStrandedWebhookSweep,
} from "./handlers/stranded-webhook-sweep";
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
  messageSendQueue: Queue<MessageSendJob>,
  syncJobsQueue: Queue<SyncQueueJob>,
): Processor<WebhookIngestJob> {
  return async (job) => {
    const traceId = createTraceId();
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
      log("warn", "worker.webhook-ingest", "webhook_events row not found, skipping", { traceId, webhookEventId });
      return;
    }
    if (event.status === "processed") {
      return;
    }

    log("info", "worker.webhook-ingest", "processing", { traceId, webhookEventId: event.id, provider: event.provider, topic: event.topic });

    await supabase
      .from("webhook_events")
      .update({ status: "processing", error: null })
      .eq("id", event.id);

    try {
      await dispatchWebhookEvent(
        event.provider,
        event.topic ?? "",
        event.payload,
        supabase,
        automationsQueue,
        messageSendQueue,
        syncJobsQueue,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", "worker.webhook-ingest", "failed", { traceId, webhookEventId: event.id, provider: event.provider, error: message });
      await supabase
        .from("webhook_events")
        .update({ status: "failed", error: message })
        .eq("id", event.id);
      throw error;
    }

    log("info", "worker.webhook-ingest", "processed", { traceId, webhookEventId: event.id, provider: event.provider });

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
function createProcessSyncJob(
  syncJobsQueue: Queue<SyncQueueJob>,
  webhookIngestQueue: Queue<WebhookIngestJob>,
  automationsQueue?: Queue<AutomationQueueJob>,
): Processor<SyncQueueJob> {
  return async (job) => {
    const data = job.data;

    // Courier tracking used to live on its own queue (a 5th always-on Worker).
    // Folded into sync-jobs so Upstash only pays for four idle long-poll loops.
    if (job.name === COURIER_TRACKING_POLL_JOB_NAME || (data as { kind?: string }).kind === "courier-tracking-poll") {
      const supabase = getServiceClient();
      const reason = (data as { reason?: string }).reason;
      if (reason === "activity") {
        const settings = await loadAutomationClockSettings(supabase);
        if (settings.courier_sync_mode !== "always_live") {
          log("info", "worker.courier-tracking-poll", "skipped activity job; mode is not always_live", {
            mode: settings.courier_sync_mode,
          });
          return;
        }
      }
      await runCourierTrackingPoll(supabase, automationsQueue);
      await runBookingReconciliation(supabase);
      return;
    }

    if ((data as { kind?: string }).kind === "stranded-webhook-sweep") {
      const supabase = getServiceClient();
      await runStrandedWebhookSweep(supabase, webhookIngestQueue);
      return;
    }

    if ((data as { kind?: string }).kind === "purge-deleted-orders") {
      const supabase = getServiceClient();
      await runPurgeDeletedOrders(supabase);
      return;
    }

    if ((data as { kind?: string }).kind === "inbox-sync") {
      const supabase = getServiceClient();
      const reason = (data as { reason?: string }).reason;
      if (reason === "activity") {
        const settings = await loadAutomationClockSettings(supabase);
        if (settings.inbox_sync_mode !== "always_live") {
          log("info", "worker.inbox-sync", "skipped activity job; mode is not always_live", {
            mode: settings.inbox_sync_mode,
          });
          return;
        }
      }
      await runInboxSync(supabase, webhookIngestQueue);
      return;
    }

    if ((data as { kind?: string }).kind === "shopify-sync") {
      const supabase = getServiceClient();
      const reason = (data as { reason?: string }).reason;
      if (reason === "activity") {
        const settings = await loadAutomationClockSettings(supabase);
        if (settings.shopify_sync_mode !== "always_live") {
          log("info", "worker.shopify-sync", "skipped activity job; mode is not always_live", {
            mode: settings.shopify_sync_mode,
          });
          return;
        }
      }
      await runShopifyWebhookCatchUp(supabase, webhookIngestQueue);
      return;
    }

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
      log("info", "worker.sync-jobs", "reconcile scan enqueued jobs", { count: rows?.length ?? 0 });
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
      log("info", "worker.sync-jobs", `${kind} enqueued jobs`, { count: rows?.length ?? 0 });
      return;
    }

    const supabase = getServiceClient();
    const { provider, integrationId, mode } = data as SyncJob;

    switch (provider) {
      case "shopify":
        if (mode === "backfill" || mode === "reconcile") {
          await runShopifySync(supabase, integrationId, mode);
        } else {
          log("warn", "worker.sync-jobs", "unhandled shopify sync mode, marking processed", { mode });
        }
        return;
      case "meta_ads":
        if (mode === "insights-sync") {
          await runMetaInsightsSync(supabase, integrationId);
        } else if (mode === "token-refresh") {
          await runMetaTokenRefresh(supabase, integrationId);
        } else {
          log("warn", "worker.sync-jobs", "unhandled meta_ads sync mode, marking processed", { mode });
        }
        return;
      default:
        log("warn", "worker.sync-jobs", "unhandled sync-jobs provider, marking processed", {
          provider,
          mode,
        });
        return;
    }
  };
}

/**
 * Builds the courier-tracking + booking-reconciliation processor. Kept for
 * tests / one-shot calls; the live schedule now runs on `sync-jobs` so we do
 * not need a dedicated always-on Worker for this cadence.
 */
function createProcessCourierTrackingPoll(): Processor {
  return async () => {
    const supabase = getServiceClient();
    await runCourierTrackingPoll(supabase);
    await runBookingReconciliation(supabase);
  };
}

/**
 * Concurrency for queues whose jobs are dominated by waiting on a
 * third-party HTTP call (WhatsApp, ManyChat, Shopify, Meta).
 *
 * BullMQ defaults to 1, which meant a single slow call blocked its whole
 * queue for the duration -- and before those clients had a timeout, a hung
 * connection blocked it indefinitely with nothing thrown and nothing logged.
 * `fetchWithTimeout` now caps any single call, and this makes one slow call
 * cost a slot rather than the queue. Kept modest deliberately: these jobs
 * are I/O-bound, not CPU-bound, and every provider here rate-limits.
 */
const IO_BOUND_CONCURRENCY = 5;

export function registerWorkers(
  connection: IORedis,
  syncJobsQueue: Queue<SyncQueueJob>,
  automationsQueue: Queue<AutomationQueueJob>,
  messageSendQueue: Queue<MessageSendJob>,
  webhookIngestQueue: Queue<WebhookIngestJob>,
): Worker[] {
  const workerDefaults = { connection, ...BULLMQ_WORKER_OPTIONS };

  const webhookIngestWorker = new Worker(
    QUEUE_NAMES.WEBHOOK_INGEST,
    createProcessWebhookIngest(automationsQueue, messageSendQueue, syncJobsQueue),
    {
      ...workerDefaults,
      // Parallelize ingest modestly so a slow Shopify/WA handler does not
      // serialize the whole inbound pipe. Kept below IO_BOUND_CONCURRENCY
      // because webhook handlers also hit provider APIs with their own limits.
      concurrency: 3,
      // Only this queue's jobs use WEBHOOK_INGEST_BACKOFF_TYPE (set in
      // WEBHOOK_INGEST_JOB_OPTIONS by the webhook receiver), so the strategy
      // can apply the schedule unconditionally.
      settings: {
        backoffStrategy: (attemptsMade) => webhookIngestBackoffDelay(attemptsMade),
      },
    },
  );

  const syncJobsWorker = new Worker(
    QUEUE_NAMES.SYNC_JOBS,
    createProcessSyncJob(syncJobsQueue, webhookIngestQueue, automationsQueue),
    {
      ...workerDefaults,
      concurrency: IO_BOUND_CONCURRENCY,
    },
  );

  const automationsWorker = new Worker(
    QUEUE_NAMES.AUTOMATIONS,
    createProcessAutomationJob(automationsQueue, messageSendQueue, syncJobsQueue),
    { ...workerDefaults, concurrency: IO_BOUND_CONCURRENCY },
  );

  const messageSendWorker = new Worker(QUEUE_NAMES.MESSAGE_SEND, createProcessMessageSend(syncJobsQueue), {
    ...workerDefaults,
    concurrency: IO_BOUND_CONCURRENCY,
  });

  // Four workers only — courier tracking is handled by sync-jobs (see above).
  const workers = [webhookIngestWorker, syncJobsWorker, automationsWorker, messageSendWorker];

  for (const worker of workers) {
    worker.on("ready", () => {
      log("info", "worker.lifecycle", "worker ready", { queue: worker.name });
    });
    worker.on("failed", (job, err) => {
      log("error", "worker.lifecycle", "job failed", {
        queue: worker.name,
        jobId: job?.id ?? null,
        error: err instanceof Error ? err.message : String(err),
      });
      // One integration point covers every queue's every job failure --
      // real error tracking for the worker (previously nothing existed
      // here). `job.attemptsMade`/`job.opts.attempts` distinguishes a
      // final failure from one that will still retry.
      Sentry.captureException(err, {
        tags: { queue: worker.name, jobName: job?.name },
        extra: {
          jobId: job?.id,
          attemptsMade: job?.attemptsMade,
          maxAttempts: job?.opts?.attempts,
        },
      });
    });
  }

  return workers;
}

/** @internal Exported for unit tests that drive the courier poll processor directly. */
export { createProcessCourierTrackingPoll };
