// MUST be the first import -- see instrument.ts for why.
import "./instrument";

import * as Sentry from "@sentry/node";
import {
  APP_NAME,
  COURIER_TRACKING_POLL_JOB_NAME,
  log,
  META_TOKEN_REFRESH_CRON,
  META_TOKEN_REFRESH_JOB_NAME,
  PURGE_DELETED_ORDERS_CRON,
  PURGE_DELETED_ORDERS_JOB_NAME,
} from "@fabble/shared";
import { createRedisConnection } from "./connection";
import {
  applyAutomationClockSchedulers,
  loadAutomationClockSettings,
} from "./handlers/automations/clock-schedulers";
import { startHealthServer } from "./health-server";
import { startIdleShutdown } from "./idle-shutdown";
import { createQueues } from "./queues";
import { getServiceClient } from "./supabase";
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

  // Spec 5.2: daily, refresh any Meta Ads long-lived tokens nearing expiry
  // (security job — not an ops-editable data-pull knob on Automation Clock).
  await queues.syncJobs.upsertJobScheduler(
    META_TOKEN_REFRESH_JOB_NAME,
    { pattern: META_TOKEN_REFRESH_CRON },
    { name: META_TOKEN_REFRESH_JOB_NAME, data: { kind: "meta-token-refresh-scan" } },
  );
  console.log(`Scheduled Meta Ads token refresh scan (${META_TOKEN_REFRESH_CRON})`);

  // Daily: permanently delete orders soft-deleted for longer than the
  // retention window (recovery happens on /orders/deleted before then).
  await queues.syncJobs.upsertJobScheduler(
    PURGE_DELETED_ORDERS_JOB_NAME,
    { pattern: PURGE_DELETED_ORDERS_CRON },
    { name: PURGE_DELETED_ORDERS_JOB_NAME, data: { kind: "purge-deleted-orders" } },
  );
  console.log(`Scheduled deleted-orders purge (${PURGE_DELETED_ORDERS_CRON})`);

  // Legacy queue cleanup: courier poll used to live on its own always-on Worker.
  try {
    await queues.courierTrackingPoll.removeJobScheduler(COURIER_TRACKING_POLL_JOB_NAME);
  } catch {
    // Scheduler may already be gone on fresh installs.
  }

  // Automation Clock: scanners + Courier / Inbox / Meta insights / Shopify
  // reconcile — intervals from automation_clock_settings (reloadable live).
  const clockSettings = await loadAutomationClockSettings(getServiceClient());
  await applyAutomationClockSchedulers(queues.automations, queues.syncJobs, clockSettings);
  console.log("Scheduled automation clock + data-sync jobs from automation_clock_settings");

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
