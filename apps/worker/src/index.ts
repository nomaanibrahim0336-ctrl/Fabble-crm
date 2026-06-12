import {
  APP_NAME,
  AUTOMATION_NO_CONFIRMATION_SCAN_CRON,
  AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME,
  RECONCILE_SCAN_CRON,
  RECONCILE_SCAN_JOB_NAME,
} from "@fabble/shared";
import { createRedisConnection } from "./connection";
import { createQueues } from "./queues";
import { registerWorkers } from "./workers";

async function main(): Promise<void> {
  console.log(`${APP_NAME} worker starting...`);

  const connection = createRedisConnection();

  connection.on("connect", () => {
    console.log("Connected to Redis");
  });
  connection.on("error", (err) => {
    console.error("Redis connection error:", err.message);
  });

  const queues = createQueues(connection);
  console.log(
    "Registered queues:",
    Object.values(queues)
      .map((q) => q.name)
      .join(", "),
  );

  const workers = registerWorkers(connection, queues.syncJobs, queues.automations);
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

  // NOTE: cron-based repeatable jobs for "courier-tracking-poll" will be
  // scheduled here in a later step.

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`Received ${signal}, shutting down...`);
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled(Object.values(queues).map((q) => q.close()));
    connection.disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Worker failed to start:", err);
  process.exit(1);
});
