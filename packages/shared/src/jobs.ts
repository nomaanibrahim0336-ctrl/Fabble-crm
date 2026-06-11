/**
 * Typed job contracts shared between job producers (apps/web) and the
 * consumer (apps/worker). Plain types/objects only — this package does not
 * depend on bullmq; the shapes are structurally compatible with BullMQ's
 * `JobsOptions`.
 */

/** Payload of every job on the `webhook-ingest` queue (spec 3 / 10). */
export interface WebhookIngestJob {
  /** PK of the raw `webhook_events` row stored by the receiver. */
  webhookEventId: string;
  /** e.g. 'shopify', 'whatsapp', 'manychat' */
  provider: string;
  /** e.g. 'orders/create' */
  topic: string;
}

/** Name passed to `queue.add(name, ...)` for webhook-ingest jobs. */
export function webhookIngestJobName(provider: string, topic: string): string {
  return `${provider}:${topic}`;
}

/**
 * Retry schedule (spec 10): exponential backoff 1m → 5m → 30m → 2h, then the
 * job stays in BullMQ's failed set (the dead-letter list surfaced in
 * Settings → System Health).
 */
export const WEBHOOK_INGEST_RETRY_DELAYS_MS = [
  60_000, // 1 minute
  300_000, // 5 minutes
  1_800_000, // 30 minutes
  7_200_000, // 2 hours
] as const;

/** 1 initial attempt + one retry per delay above. */
export const WEBHOOK_INGEST_MAX_ATTEMPTS =
  WEBHOOK_INGEST_RETRY_DELAYS_MS.length + 1;

/**
 * Custom BullMQ backoff type name. The worker registers a
 * `settings.backoffStrategy` under this name that maps attempt number →
 * delay from {@link WEBHOOK_INGEST_RETRY_DELAYS_MS}.
 */
export const WEBHOOK_INGEST_BACKOFF_TYPE = "webhook-ingest-backoff";

/**
 * Delay (ms) before retry number `attemptsMade` (1-based: 1 = first retry).
 * Used by the worker's custom backoff strategy.
 */
export function webhookIngestBackoffDelay(attemptsMade: number): number {
  const index = Math.max(0, attemptsMade - 1);
  return (
    WEBHOOK_INGEST_RETRY_DELAYS_MS[index] ??
    WEBHOOK_INGEST_RETRY_DELAYS_MS[WEBHOOK_INGEST_RETRY_DELAYS_MS.length - 1] ??
    7_200_000
  );
}

/**
 * Default job options for webhook-ingest jobs. Structurally a BullMQ
 * `JobsOptions` — set by producers (web receiver) and as the queue default
 * in the worker.
 */
export const WEBHOOK_INGEST_JOB_OPTIONS = {
  attempts: WEBHOOK_INGEST_MAX_ATTEMPTS,
  backoff: { type: WEBHOOK_INGEST_BACKOFF_TYPE },
  // Keep a day of completed jobs for debugging; never auto-drop failures —
  // the failed set IS the dead-letter queue (spec 10).
  removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
  removeOnFail: false,
} as const;
