/**
 * BullMQ job producer for the web app (spec 3 / 10).
 *
 * The web app (Vercel) and the worker (Railway) are separate services that
 * share one Redis (REDIS_URL). The web app only ever PRODUCES jobs — it adds
 * them to a queue and the worker consumes them. No `Worker` is created here.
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
  type AutomationTriggerJob,
  type SyncJob,
  type WebhookIngestJob,
} from "@fabble/shared";

interface QueueGlobal {
  __fabbleQueueConnection?: IORedis;
  __fabbleWebhookIngestQueue?: Queue<WebhookIngestJob>;
  __fabbleSyncJobsQueue?: Queue<SyncJob>;
  __fabbleAutomationsQueue?: Queue<AutomationTriggerJob>;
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

/** Lazily-created, invocation-spanning producer for `automations` (spec 4.9 / 6.8). */
export function getAutomationsQueue(): Queue<AutomationTriggerJob> {
  if (!globalRef.__fabbleAutomationsQueue) {
    globalRef.__fabbleAutomationsQueue = new Queue<AutomationTriggerJob>(QUEUE_NAMES.AUTOMATIONS, {
      connection: getConnection(),
    });
  }
  return globalRef.__fabbleAutomationsQueue;
}

/**
 * Enqueues an automation trigger (spec 6.8). Failures are logged and
 * swallowed — a Redis hiccup must never fail the order/shipment write that
 * triggered it.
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
  } catch (error) {
    log("error", "queue.automations", "failed to enqueue automation trigger", {
      trigger: job.trigger,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
