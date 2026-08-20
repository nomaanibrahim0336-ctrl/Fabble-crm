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
  // Retention counts sized for a capacity-capped Redis (30MB, e.g. Redis
  // Cloud's free tier) rather than a command-metered one -- lower counts
  // keep the retained-job footprint small regardless of monthly throughput,
  // since removeOnComplete/removeOnFail bound RETAINED count, not volume.
  removeOnComplete: { age: 24 * 60 * 60, count: 150 },
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 300 },
} as const;

/**
 * Payload of every job on the `sync-jobs` queue (spec 5C / 13.2): pulls a
 * connected provider's data into the Hub.
 *
 * - `backfill`: one-time paginated import (products, customers, last 90 days
 *   of orders) — enqueued right after a provider is connected, or on a
 *   manual "Sync now" click.
 * - `reconcile`: nightly scan over recently-updated records, the ultimate
 *   backstop for any webhook that was missed (spec 13.2).
 */
export interface SyncJob {
  /** e.g. 'shopify' */
  provider: string;
  /** `integrations.id` — identifies which connected account to sync. */
  integrationId: string;
  /**
   * `insights-sync`/`token-refresh` are Meta Ads-specific (spec 5.2): pull
   * campaigns + insights, or refresh the long-lived access token.
   */
  mode: "backfill" | "reconcile" | "insights-sync" | "token-refresh";
}

/** Name passed to `queue.add(name, ...)` for sync jobs. */
export function syncJobName(provider: string, mode: SyncJob["mode"]): string {
  return `${provider}:${mode}`;
}

/** Default job options for `sync-jobs` — short retry, no dead-letter needed. */
export const SYNC_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 60_000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 100 },
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 150 },
} as const;

/**
 * Repeatable job (spec 13.2): nightly, the worker scans `integrations` for
 * every connected, sync-capable provider and enqueues a `reconcile` job
 * ({@link SyncJob}) for each — the "ultimate backstop" for missed webhooks.
 */
export const RECONCILE_SCAN_JOB_NAME = "reconcile-scan";

/** 02:00 server time, every day. */
export const RECONCILE_SCAN_CRON = "0 2 * * *";

export interface ReconcileScanJob {
  kind: "reconcile-scan";
  reason?: import("./automations").SyncActivityReason;
}

/**
 * Repeatable / activity job: Shopify stranded-webhook catch-up (always_live).
 * Interval mode keeps the nightly {@link RECONCILE_SCAN_JOB_NAME} instead.
 */
export const SHOPIFY_SYNC_JOB_NAME = "shopify-sync";

export const SHOPIFY_SYNC_PROVIDERS = ["shopify"] as const;

export interface ShopifySyncJob {
  kind: "shopify-sync";
  reason?: import("./automations").SyncActivityReason;
}

/**
 * Repeatable job (spec 5.5's active-polling fallback): every 3h, the
 * worker polls Leopards for the latest status of every non-terminal
 * shipment, so a missed/failed Push API webhook self-heals instead of
 * leaving a shipment stuck reporting a stale status indefinitely.
 */
export const COURIER_TRACKING_POLL_JOB_NAME = "courier-tracking-poll";

/** Every 3 hours. */
export const COURIER_TRACKING_POLL_CRON = "0 */3 * * *";

/**
 * Repeatable job (spec 5.2): scans connected `meta_ads` accounts and
 * enqueues an `insights-sync` job ({@link SyncJob}) for each.
 * Scheduled twice daily via clock `meta_insights_time_1` / `meta_insights_time_2`.
 */
export const META_INSIGHTS_SYNC_JOB_NAME = "meta-insights-scan";

/** BullMQ scheduler ids for the two daily Meta insights pulls. */
export const META_INSIGHTS_SYNC_AM_SCHEDULER = "meta-insights-scan-am";
export const META_INSIGHTS_SYNC_PM_SCHEDULER = "meta-insights-scan-pm";

/** Legacy fallback every 12 hours (replaced by twice-daily local times). */
export const META_INSIGHTS_SYNC_CRON = "0 */12 * * *";

export interface MetaInsightsScanJob {
  kind: "meta-insights-scan";
  reason?: import("./automations").SyncActivityReason;
}

/**
 * Repeatable job (spec 5.2): daily, scans `integrations` for connected
 * `meta_ads` accounts whose long-lived token is nearing expiry and enqueues
 * a `token-refresh` job ({@link SyncJob}) for each.
 */
export const META_TOKEN_REFRESH_JOB_NAME = "meta-token-refresh-scan";

/** 03:00 server time, every day. */
export const META_TOKEN_REFRESH_CRON = "0 3 * * *";

export interface MetaTokenRefreshScanJob {
  kind: "meta-token-refresh-scan";
}

/** Courier tracking + booking reconciliation, scheduled on `sync-jobs` (Upstash-thrifty). */
export interface CourierTrackingPollJob {
  kind: "courier-tracking-poll";
  reason?: import("./automations").SyncActivityReason;
}

/** Union of every payload shape enqueued on the `sync-jobs` queue. */
export type SyncQueueJob =
  | SyncJob
  | ReconcileScanJob
  | ShopifySyncJob
  | MetaInsightsScanJob
  | MetaTokenRefreshScanJob
  | CourierTrackingPollJob
  | StrandedWebhookSweepJob
  | InboxSyncJob
  | PurgeDeletedOrdersJob;

/**
 * Payload of every job on the `automations` queue (spec 4.9 / 6.8).
 *
 * A fresh trigger (`ruleId` unset) evaluates every active rule for
 * `trigger` against the entity's context and runs each matching rule's
 * actions from the start. A resumed job (`ruleId` + `actionIndex` set) is
 * enqueued by a `wait` action to continue a single rule's remaining actions
 * after the delay.
 */
export interface AutomationTriggerJob {
  trigger: import("./automations").AutomationTrigger;
  /** PK of the `orders` row (order.* / shipment.* triggers) or `checkouts` row (cart.abandoned). */
  entityId: string;
  /** Set when resuming a single rule after a `wait` action. */
  ruleId?: string;
  /** Index into `actions` to resume from. Only set together with `ruleId`. */
  actionIndex?: number;
  /**
   * When set (without `actionIndex`), run only this rule for the trigger —
   * used by automation-schedule-tick so hourly/daily firings do not fan out
   * to every other active rule on the same trigger.
   */
  onlyRuleId?: string;
}

/**
 * Nightly scan (spec 6.8 recipe 2): finds `orders` in status `new`/`confirming`
 * created >24h ago and fires `order.no_confirmation_24h` for each.
 */
export const AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME = "automation-no-confirmation-scan";

/** Every hour (was 30m) — pairs with the 24h stuck-order window without half-hour Redis scheduler chatter. */
export const AUTOMATION_NO_CONFIRMATION_SCAN_CRON = "0 * * * *";

export interface AutomationNoConfirmationScanJob {
  kind: "automation-no-confirmation-scan";
}

/**
 * Repeatable scan (spec 5.6 #3 / 6.8 recipe 7): finds `checkouts` rows that
 * are not yet completed, not yet flagged for recovery, have an email or
 * phone, and whose `shopify_updated_at` is >2h old, then fires
 * `cart.abandoned` for each.
 */
export const CART_ABANDONED_SCAN_JOB_NAME = "cart-abandoned-scan";

/** Every 30 minutes (was 15) — abandoned-cart recovery does not need sub-hour churn on Redis. */
export const CART_ABANDONED_SCAN_CRON = "*/30 * * * *";

export interface CartAbandonedScanJob {
  kind: "cart-abandoned-scan";
}

/**
 * Repeatable job (spec 11, Phase 4): daily, sends an end-of-day business
 * summary (orders, revenue, pending confirmations, in-transit, low-stock
 * count) to the WhatsApp number configured as `summary_recipient_phone` on
 * the connected WhatsApp integration.
 */
export const DAILY_SUMMARY_JOB_NAME = "daily-summary";

/** 17:00 UTC = 22:00 PKT, every day. */
export const DAILY_SUMMARY_CRON = "0 17 * * *";

export interface DailySummaryJob {
  kind: "daily-summary";
}

/**
 * Repeatable job: finds `webhook_events` rows stuck at `status='received'`
 * -- stored durably by the receiving route, but never successfully enqueued
 * onto `webhook-ingest` (e.g. a Redis outage at the moment of the request)
 * -- and re-enqueues each with `jobId = webhook_events.id`, matching the
 * receiver's own dedupe key. Without this, a stranded row depends entirely
 * on the provider retrying the original HTTP delivery; if the outage
 * outlives the provider's retry budget (or the provider doesn't retry at
 * all), the event is never processed.
 */
export const STRANDED_WEBHOOK_SWEEP_JOB_NAME = "stranded-webhook-sweep";

/** Every 10 minutes -- matches the "older than 10 min" staleness window below. */
export const STRANDED_WEBHOOK_SWEEP_CRON = "*/10 * * * *";

/** Rows younger than this are still within their normal store-then-enqueue window, not stranded. */
export const STRANDED_WEBHOOK_SWEEP_STALE_AFTER_MS = 10 * 60 * 1000;

export interface StrandedWebhookSweepJob {
  kind: "stranded-webhook-sweep";
}

/**
 * Repeatable job: daily, permanently deletes `orders` rows that have been
 * soft-deleted (`deleted_at` set) for longer than
 * {@link PURGE_DELETED_ORDERS_RETENTION_DAYS}. Deletes that order's
 * `shipments` rows first (`shipments.order_id` has no cascade, deliberately,
 * so shipment history survives an order edit — but that means it must be
 * cleared explicitly before the order row itself can go); `order_items`,
 * `order_timeline`, `order_fulfillment_state/_events` and
 * `failed_delivery_costs` all cascade automatically.
 *
 * A security/hygiene-style job, not an ops-editable data knob — kept off
 * the Automation Clock UI, same reasoning as {@link META_TOKEN_REFRESH_JOB_NAME}.
 */
export const PURGE_DELETED_ORDERS_JOB_NAME = "purge-deleted-orders";

/** 04:00 server time, every day. */
export const PURGE_DELETED_ORDERS_CRON = "0 4 * * *";

/** Soft-deleted orders older than this are eligible for permanent deletion. */
export const PURGE_DELETED_ORDERS_RETENTION_DAYS = 7;

export interface PurgeDeletedOrdersJob {
  kind: "purge-deleted-orders";
}

/**
 * Repeatable / activity job: inbox catch-up — re-enqueues stranded messaging
 * webhook events (`whatsapp` / `manychat`) so Inbox stays consistent when a
 * provider webhook was stored but never made it onto `webhook-ingest`.
 *
 * In `always_live` mode the cron is removed and jobs are enqueued on message
 * receive/send (`reason: "activity"`). Interval mode keeps the clock cron.
 */
export const INBOX_SYNC_JOB_NAME = "inbox-sync";

/** Every 15 minutes (default; overridden by automation_clock_settings.inbox_sync_minutes). */
export const INBOX_SYNC_CRON = "*/15 * * * *";

/** Providers treated as Inbox / messaging for the inbox-sync catch-up job. */
export const INBOX_SYNC_PROVIDERS = ["whatsapp", "manychat"] as const;

export type InboxSyncReason = import("./automations").SyncActivityReason;

export interface InboxSyncJob {
  kind: "inbox-sync";
  /**
   * Why this job was enqueued. Activity jobs no-op unless
   * `automation_clock_settings.inbox_sync_mode` is `always_live`.
   * Omitted / interval / manual always run.
   */
  reason?: InboxSyncReason;
}

/**
 * One-shot job (fired right after an order is created): starts the Order
 * Fulfillment Automation's Verification stage for `orderId`, if the master
 * switch and Verification stage toggle are both on. A no-op (logged) if
 * either is off, or if a fulfillment-state row already exists for this order
 * (idempotent — Shopify may redeliver `orders/create`).
 */
export interface FulfillmentAutomationStartJob {
  kind: "fulfillment-automation-start";
  orderId: string;
}

/**
 * Repeatable job: the Order Fulfillment Automation's single sweep pass —
 * sends due 24h/48h reminders and 24h-after-reply reconsideration messages,
 * and polls in-flight shipments for stage-relevant status changes (dispatch
 * confirmation, out-for-delivery, delivered, failed attempt). Skips any row
 * whose stage is currently toggled off (freeze-in-place) or if the master
 * switch itself is off.
 */
export const FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME = "fulfillment-automation-sweep";

/** Every 15 minutes — frequent enough that delivery-status updates feel timely without being a new always-on Worker. */
export const FULFILLMENT_AUTOMATION_SWEEP_CRON = "*/15 * * * *";

export interface FulfillmentAutomationSweepJob {
  kind: "fulfillment-automation-sweep";
}

/**
 * Every-minute tick: evaluates active hourly/daily automation_rules and
 * enqueues trigger jobs for due slots (idempotent via automation_schedule_firings).
 */
export const AUTOMATION_SCHEDULE_TICK_JOB_NAME = "automation-schedule-tick";

/** Every minute. */
export const AUTOMATION_SCHEDULE_TICK_CRON = "* * * * *";

export interface AutomationScheduleTickJob {
  kind: "automation-schedule-tick";
}

/** Reloads BullMQ repeatable scanners from automation_clock_settings. */
export const AUTOMATION_CLOCK_RELOAD_JOB_NAME = "automation-clock-reload";

export interface AutomationClockReloadJob {
  kind: "automation-clock-reload";
}

/** Union of every payload shape enqueued on the `automations` queue. */
export type AutomationQueueJob =
  | AutomationTriggerJob
  | AutomationNoConfirmationScanJob
  | CartAbandonedScanJob
  | DailySummaryJob
  | FulfillmentAutomationStartJob
  | FulfillmentAutomationSweepJob
  | AutomationScheduleTickJob
  | AutomationClockReloadJob;

/** Default job options for `automations` — short retry, no dead-letter needed. */
export const AUTOMATION_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 60_000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 150 },
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 150 },
} as const;

/**
 * Payload of every job on the `message-send` queue (spec 6.9): delivers one
 * already-stored `messages` row (`status='pending'`) over the channel its
 * conversation belongs to.
 *
 * Producers write the `messages` row first (capturing everything needed to
 * send: `type`, `body`, and for templates `template_language` /
 * `template_components`), then enqueue with `jobId: messageId` so a retried
 * or duplicate enqueue of the same row is a BullMQ no-op.
 */
export interface MessageSendJob {
  /** PK of the `messages` row to deliver. */
  messageId: string;
}

/** Name passed to `queue.add(name, ...)` for message-send jobs. */
export function messageSendJobName(channel: string): string {
  return `${channel}:send`;
}

/**
 * Default job options for `message-send`. Retries cover transient Graph API
 * failures (network blips, momentary rate limiting); the row's `error`
 * column reflects the most recent attempt's failure so a UI can surface
 * "failed to send" without waiting for the dead-letter set.
 */
export const MESSAGE_SEND_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 150 },
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 150 },
} as const;

/**
 * BullMQ Worker options tuned for managed Redis with a tight command quota
 * (Upstash free = 500k cmds/month). Defaults are extremely chatty when idle:
 * `drainDelay: 5` renews a blocking pop every 5s per worker, and
 * `stalledInterval: 30000` runs a multi-command stalled-job sweep every 30s
 * per queue — five always-on workers alone can burn the monthly quota in a
 * day. Raising these does not add meaningful job latency: BZPOPMIN still
 * returns as soon as a job is added; only empty-queue renewals get slower.
 */
export const BULLMQ_WORKER_OPTIONS = {
  /** Seconds to long-poll when the queue is empty (BullMQ default: 5). */
  drainDelay: 60,
  /** Ms between stalled-job sweeps (BullMQ default: 30_000). */
  stalledInterval: 300_000,
  /** Keep locks longer than the stalled interval so idle renewals stay rare. */
  lockDuration: 120_000,
} as const;
