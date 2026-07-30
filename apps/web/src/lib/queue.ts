/**
 * BullMQ job producer for the web app (spec 3 / 10).
 *
 * The web app (Vercel) and the worker (ECS) are separate services that
 * share one Redis (REDIS_URL). The web app only ever PRODUCES jobs — it adds
 * them to a queue and the worker consumes them. No `Worker` is created here.
 *
 * After each enqueue in Auto mode we ask ECS to wake the worker (scale 0→1).
 * That is how free-tier Upstash stays usable for a month: Redis is idle when
 * the worker is scaled to zero; jobs still process without clicking Sync Now.
 *
 * Serverless note: module scope survives across invocations of a warm
 * lambda, so the Queue + its ioredis connection are cached on `globalThis`
 * (the same pattern Next.js docs use for Prisma). A cold start pays the
 * connection cost once; everything after reuses it. The connection is
 * created lazily — importing this module never touches the network, so
 * `next build` works without Redis.
 */

import { Queue } from "bullmq";
import IORedis from "ioredis";
import {
  AUTOMATION_JOB_OPTIONS,
  buildRedisConnectionOptions,
  log,
  QUEUE_NAMES,
  SYNC_JOB_OPTIONS,
  WEBHOOK_INGEST_JOB_OPTIONS,
  type AutomationQueueJob,
  type AutomationTriggerJob,
  type FulfillmentAutomationStartJob,
  type SyncJob,
  type WebhookIngestJob,
} from "@fabble/shared";

import { ensureWorkerAwake } from "@/lib/worker-wake";

interface QueueGlobal {
  __fabbleQueueConnection?: IORedis;
  __fabbleWebhookIngestQueue?: Queue<WebhookIngestJob>;
  __fabbleSyncJobsQueue?: Queue<SyncJob>;
  __fabbleAutomationsQueue?: Queue<AutomationQueueJob>;
}

const globalRef = globalThis as unknown as QueueGlobal;

function getConnection(): IORedis {
  if (!globalRef.__fabbleQueueConnection) {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error("Missing required environment variable: REDIS_URL");
    }
    globalRef.__fabbleQueueConnection = new IORedis(
      url,
      buildRedisConnectionOptions(url, {
        // BullMQ requirement.
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        // Fail fast inside a request instead of queueing commands forever
        // when Redis is unreachable.
        connectTimeout: 5_000,
      }),
    );
    globalRef.__fabbleQueueConnection.on("error", (err) => {
      log("error", "queue.redis", err.message);
    });
  }
  return globalRef.__fabbleQueueConnection;
}

function wakeAfterEnqueue(reason: string): void {
  void ensureWorkerAwake({ reason }).catch(() => undefined);
}

/** Lazily-created, invocation-spanning producer for `webhook-ingest`. */
export function getWebhookIngestQueue(): Queue<WebhookIngestJob> {
  if (!globalRef.__fabbleWebhookIngestQueue) {
    globalRef.__fabbleWebhookIngestQueue = new Queue<WebhookIngestJob>(
      QUEUE_NAMES.WEBHOOK_INGEST,
      { connection: getConnection() },
    );
  }
  return globalRef.__fabbleWebhookIngestQueue;
}

/** Lazily-created, invocation-spanning producer for `sync-jobs` (spec 5C / 13.2). */
export function getSyncJobsQueue(): Queue<SyncJob> {
  if (!globalRef.__fabbleSyncJobsQueue) {
    globalRef.__fabbleSyncJobsQueue = new Queue<SyncJob>(QUEUE_NAMES.SYNC_JOBS, {
      connection: getConnection(),
    });
  }
  return globalRef.__fabbleSyncJobsQueue;
}

/** Lazily-created, invocation-spanning producer for `automations` (spec 4.9 / 6.8 and the Order Fulfillment Automation). */
export function getAutomationsQueue(): Queue<AutomationQueueJob> {
  if (!globalRef.__fabbleAutomationsQueue) {
    globalRef.__fabbleAutomationsQueue = new Queue<AutomationQueueJob>(QUEUE_NAMES.AUTOMATIONS, {
      connection: getConnection(),
    });
  }
  return globalRef.__fabbleAutomationsQueue;
}

/**
 * Enqueues a webhook-ingest job and wakes the worker in Auto mode.
 * `jobId` defaults to `webhookEventId` for idempotent redelivery.
 */
export async function enqueueWebhookIngestJob(
  name: string,
  job: WebhookIngestJob,
  jobId: string = job.webhookEventId,
): Promise<void> {
  await getWebhookIngestQueue().add(name, job, {
    ...WEBHOOK_INGEST_JOB_OPTIONS,
    jobId,
  });
  wakeAfterEnqueue("webhook-ingest");
}

/** Enqueues a sync-jobs payload and wakes the worker in Auto mode. */
export async function enqueueSyncJob(name: string, job: SyncJob): Promise<void> {
  await getSyncJobsQueue().add(name, job, SYNC_JOB_OPTIONS);
  wakeAfterEnqueue("sync-jobs");
}

/**
 * Enqueues an automation trigger (spec 6.8). Failures are logged and
 * swallowed — a Redis hiccup must never fail the order/shipment write that
 * triggered it. Wakes the worker in Auto mode on success.
 */
export async function enqueueAutomationTrigger(job: AutomationTriggerJob): Promise<void> {
  try {
    // A deterministic jobId means a route/webhook handler that fires the
    // same trigger for the same entity twice (a retried webhook, a
    // double-submitted request) enqueues the job at most once while it's
    // still waiting/active in the queue, instead of silently duplicating
    // every action the rule runs (e.g. sending the same WhatsApp template
    // twice).
    //
    // `|` is the separator, not `:` -- BullMQ only allows a custom jobId to
    // contain `:` when splitting on it yields exactly 3 parts (an internal
    // convention for its own repeatable-job ids), so a 2- or 5-part id like
    // this one is rejected outright with "Custom Id cannot contain :".
    const jobId = job.ruleId
      ? `${job.trigger}|resume|${job.ruleId}|${job.entityId}|${job.actionIndex ?? 0}`
      : `${job.trigger}|${job.entityId}`;
    await getAutomationsQueue().add(job.trigger, job, { ...AUTOMATION_JOB_OPTIONS, jobId });
    wakeAfterEnqueue("automations");
  } catch (error) {
    log("error", "queue.automations", "failed to enqueue automation trigger", {
      trigger: job.trigger,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Starts the Order Fulfillment Automation's Verification stage for a
 * freshly created order — a no-op on the worker side if the master switch or
 * Verification stage is off. Same swallow-and-log failure handling as
 * {@link enqueueAutomationTrigger}: a Redis hiccup must never fail the order
 * write that triggered this.
 */
export async function enqueueFulfillmentAutomationStart(orderId: string): Promise<void> {
  try {
    const jobId = `fulfillment-automation-start|${orderId}`;
    const job: FulfillmentAutomationStartJob = { kind: "fulfillment-automation-start", orderId };
    await getAutomationsQueue().add("fulfillment-automation-start", job, { ...AUTOMATION_JOB_OPTIONS, jobId });
    wakeAfterEnqueue("automations");
  } catch (error) {
    log("error", "queue.automations", "failed to enqueue fulfillment automation start", {
      orderId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
