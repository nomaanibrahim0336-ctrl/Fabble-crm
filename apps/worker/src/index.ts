// MUST be the first import -- see instrument.ts for why.
import "./instrument";

import * as Sentry from "@sentry/node";
import {
  APP_NAME,
  AUTOMATION_NO_CONFIRMATION_SCAN_CRON,
  AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME,
  CART_ABANDONED_SCAN_CRON,
  CART_ABANDONED_SCAN_JOB_NAME,
  COURIER_TRACKING_POLL_CRON,
  COURIER_TRACKING_POLL_JOB_NAME,
  DAILY_SUMMARY_CRON,
  DAILY_SUMMARY_JOB_NAME,
  FULFILLMENT_AUTOMATION_SWEEP_CRON,
  FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME,
  log,
  META_INSIGHTS_SYNC_CRON,
  META_INSIGHTS_SYNC_JOB_NAME,
  META_TOKEN_REFRESH_CRON,
  META_TOKEN_REFRESH_JOB_NAME,
  RECONCILE_SCAN_CRON,
  RECONCILE_SCAN_JOB_NAME,
  STRANDED_WEBHOOK_SWEEP_CRON,
  STRANDED_WEBHOOK_SWEEP_JOB_NAME,
} from "@fabble/shared";
import { createRedisConnection } from "./connection";
import { startHealthServer } from "./health-server";
import { startIdleShutdown } from "./idle-shutdown";
import { createQueues } from "./queues";
import { registerWorkers } from "./workers";
import { fetchWorkerMode } from "./worker-mode";

async function main(): Promise<void> {
  // The banner lines below (`console.log`) are deliberately plain text, not
  // structured `log()` calls: they fire once at boot, are read by a human
  // tailing `pm2 logs` to confirm the process came up correctly, and are
  // never parsed, correlated or alerted on. Operational events -- anything
  // a log drain needs to query or page on -- use the structured logger.
  console.log(`${APP_NAME} worker starting...`);

  // Started before anything else so platforms that gate "deployment is
  // healthy" on an HTTP response (AWS App Runner) see one immediately,
  // rather than waiting on Redis/queue setup below to complete first.
  const healthServer = startHealthServer();

  const connection = createRedisConnection();

  connection.on("connect", () => {
    console.log("Connected to Redis");
  });
  connection.on("error", (err) => {
    log("error", "worker.redis", "Redis connection error", { error: err.message });
  });

  const queues = createQueues(connection);
  console.log(
    "Registered queues:",
    Object.values(queues)
      .map((q) => q.name)
      .join(", "),
  );

  const workers = registerWorkers(connection, queues.syncJobs, queues.automations, queues.messageSend, queues.webhookIngest);
  console.log(`Registered ${workers.length} workers. Waiting for jobs...`);

  // Nightly reconcile scan (spec 13.2) — the ultimate backstop for any
  // webhook that was missed. `upsertJobScheduler` is idempotent: re-running
  // the worker doesn't create duplicate repeatable jobs.
  await queues.syncJobs.upsertJobScheduler(
    RECONCILE_SCAN_JOB_NAME,
    { pattern: RECONCILE_SCAN_CRON },
    { name: RECONCILE_SCAN_JOB_NAME, data: { kind: "reconcile-scan" } },
  );
  console.log(`Scheduled nightly reconcile scan (${RECONCILE_SCAN_CRON})`);

  // Recipe 2 (spec 6.8): scan for orders stuck >24h without confirmation.
  await queues.automations.upsertJobScheduler(
    AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME,
    { pattern: AUTOMATION_NO_CONFIRMATION_SCAN_CRON },
    { name: AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME, data: { kind: "automation-no-confirmation-scan" } },
  );
  console.log(`Scheduled order.no_confirmation_24h scan (${AUTOMATION_NO_CONFIRMATION_SCAN_CRON})`);

  // Recipe 7 (spec 5.6 #3 / 6.8): scan for abandoned checkouts.
  await queues.automations.upsertJobScheduler(
    CART_ABANDONED_SCAN_JOB_NAME,
    { pattern: CART_ABANDONED_SCAN_CRON },
    { name: CART_ABANDONED_SCAN_JOB_NAME, data: { kind: "cart-abandoned-scan" } },
  );
  console.log(`Scheduled cart.abandoned scan (${CART_ABANDONED_SCAN_CRON})`);

  // Spec 5.2: every 3h, pull fresh campaigns + insights for every connected
  // Meta Ads account.
  await queues.syncJobs.upsertJobScheduler(
    META_INSIGHTS_SYNC_JOB_NAME,
    { pattern: META_INSIGHTS_SYNC_CRON },
    { name: META_INSIGHTS_SYNC_JOB_NAME, data: { kind: "meta-insights-scan" } },
  );
  console.log(`Scheduled Meta Ads insights sync (${META_INSIGHTS_SYNC_CRON})`);

  // Spec 5.2: daily, refresh any Meta Ads long-lived tokens nearing expiry.
  await queues.syncJobs.upsertJobScheduler(
    META_TOKEN_REFRESH_JOB_NAME,
    { pattern: META_TOKEN_REFRESH_CRON },
    { name: META_TOKEN_REFRESH_JOB_NAME, data: { kind: "meta-token-refresh-scan" } },
  );
  console.log(`Scheduled Meta Ads token refresh scan (${META_TOKEN_REFRESH_CRON})`);

  // Phase 4 (spec 11): daily WhatsApp business summary.
  await queues.automations.upsertJobScheduler(
    DAILY_SUMMARY_JOB_NAME,
    { pattern: DAILY_SUMMARY_CRON },
    { name: DAILY_SUMMARY_JOB_NAME, data: { kind: "daily-summary" } },
  );
  console.log(`Scheduled daily WhatsApp summary (${DAILY_SUMMARY_CRON})`);

  // Spec 5.5: every 3h, poll couriers for the latest status of every
  // non-terminal shipment -- the active-polling fallback for a missed or
  // failed Push API webhook. Scheduled on `sync-jobs` (not a dedicated
  // queue) so we do not keep a 5th always-on BullMQ Worker burning Upstash
  // commands while idle.
  try {
    await queues.courierTrackingPoll.removeJobScheduler(COURIER_TRACKING_POLL_JOB_NAME);
  } catch {
    // Scheduler may already be gone on fresh installs.
  }
  await queues.syncJobs.upsertJobScheduler(
    COURIER_TRACKING_POLL_JOB_NAME,
    { pattern: COURIER_TRACKING_POLL_CRON },
    { name: COURIER_TRACKING_POLL_JOB_NAME, data: { kind: "courier-tracking-poll" } },
  );
  console.log(`Scheduled courier tracking poll on sync-jobs (${COURIER_TRACKING_POLL_CRON})`);

  // Backstop for a webhook_events row stored durably but never successfully
  // enqueued (e.g. a Redis outage at the moment of the request) -- see
  // handlers/stranded-webhook-sweep.ts.
  await queues.syncJobs.upsertJobScheduler(
    STRANDED_WEBHOOK_SWEEP_JOB_NAME,
    { pattern: STRANDED_WEBHOOK_SWEEP_CRON },
    { name: STRANDED_WEBHOOK_SWEEP_JOB_NAME, data: { kind: "stranded-webhook-sweep" } },
  );
  console.log(`Scheduled stranded webhook sweep (${STRANDED_WEBHOOK_SWEEP_CRON})`);

  // Order Fulfillment Automation's reminder/reconsideration/delivery-tracking
  // sweep — a no-op pass whenever the master switch is off or nothing is
  // in-flight (see handlers/fulfillment-automation/sweep.ts).
  await queues.automations.upsertJobScheduler(
    FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME,
    { pattern: FULFILLMENT_AUTOMATION_SWEEP_CRON },
    { name: FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME, data: { kind: "fulfillment-automation-sweep" } },
  );
  console.log(`Scheduled fulfillment automation sweep (${FULFILLMENT_AUTOMATION_SWEEP_CRON})`);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`Received ${signal}, shutting down...`);
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled(Object.values(queues).map((q) => q.close()));
    connection.disconnect();
    healthServer.close();
    process.exit(0);
  };

  // Respect dashboard mode from Supabase; idle-shutdown runs unless mode is auto.
  startIdleShutdown(queues, fetchWorkerMode, () => shutdown("idle-shutdown"));
  const bootMode = await fetchWorkerMode();
  console.log(`Worker mode (from dashboard DB): ${bootMode}. Idle-shutdown active unless mode is auto.`);

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  log("error", "worker.startup", "worker failed to start", {
    error: err instanceof Error ? err.message : String(err),
  });
  Sentry.captureException(err);
  // Sentry's Node SDK sends events over the network asynchronously; give
  // it a moment to flush before the process exits, or a fatal startup
  // error (the case that matters most) would silently never be reported.
  void Sentry.close(2_000).finally(() => process.exit(1));
});
