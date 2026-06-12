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
import { QUEUE_NAMES, type SyncJob, type WebhookIngestJob } from "@fabble/shared";

interface QueueGlobal {
  __fabbleQueueConnection?: IORedis;
  __fabbleWebhookIngestQueue?: Queue<WebhookIngestJob>;
  __fabbleSyncJobsQueue?: Queue<SyncJob>;
}

const globalRef = globalThis as unknown as QueueGlobal;

function getConnection(): IORedis {
  if (!globalRef.__fabbleQueueConnection) {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error("Missing required environment variable: REDIS_URL");
    }
    globalRef.__fabbleQueueConnection = new IORedis(url, {
      // BullMQ requirement.
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      // Fail fast inside a request instead of queueing commands forever
      // when Redis is unreachable.
      connectTimeout: 5_000,
    });
    globalRef.__fabbleQueueConnection.on("error", (err) => {
      console.error(
        JSON.stringify({ at: "queue.redis", level: "error", message: err.message }),
      );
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
