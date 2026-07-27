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
  log,
  META_INSIGHTS_SYNC_CRON,
  META_INSIGHTS_SYNC_JOB_NAME,
  META_TOKEN_REFRESH_CRON,
  META_TOKEN_REFRESH_JOB_NAME,
  RECONCILE_SCAN_CRON,
  RECONCILE_SCAN_JOB_NAME,
} from "@fabble/shared";
import { createRedisConnection } from "./connection";
import { startHealthServer } from "./health-server";
import { startIdleShutdown } from "./idle-shutdown";
import { createQueues } from "./queues";
import { registerWorkers } from "./workers";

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

  const workers = registerWorkers(connection, queues.syncJobs, queues.automations, queues.messageSend);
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

  // Spec 5.5: every 3h, poll Leopards for the latest status of every
  // non-terminal shipment -- the active-polling fallback for a missed or
  // failed Push API webhook. `queues.courierTrackingPoll` already exists;
  // this was previously never scheduled, so the queue's worker (also
  // previously a no-op stub, now a real processor) sat idle forever.
  await queues.courierTrackingPoll.upsertJobScheduler(
    COURIER_TRACKING_POLL_JOB_NAME,
    { pattern: COURIER_TRACKING_POLL_CRON },
    { name: COURIER_TRACKING_POLL_JOB_NAME, data: {} },
  );
  console.log(`Scheduled courier tracking poll (${COURIER_TRACKING_POLL_CRON})`);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`Received ${signal}, shutting down...`);
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled(Object.values(queues).map((q) => q.close()));
    connection.disconnect();
    healthServer.close();
    process.exit(0);
  };

  // In manual/sync-now mode: shut down automatically once all queues drain.
  // In auto mode the worker is always-on — no idle shutdown.
  const workerMode = process.env.WORKER_MODE ?? "manual";
  if (workerMode !== "auto") {
    startIdleShutdown(queues, () => shutdown("idle-shutdown"));
    console.log(`Idle-shutdown active (mode=${workerMode}): will stop after queues are empty for 2 min.`);
  }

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
