/**
 * Idle-shutdown for manual / sync-now runs.
 *
 * Polls queue depth and the dashboard mode in Supabase. When mode is `auto`,
 * never shuts down. When mode is `manual` and queues stay empty for
 * `IDLE_THRESHOLD_MS`, scales ECS to 0 (if configured) and exits.
 *
 * Poll interval is deliberately coarse: each tick issues several Redis
 * `getJobCounts` calls, and on Upstash free tier those count against the
 * monthly command quota.
 */

import type { Queue } from "bullmq";
import { log } from "@fabble/shared";
import type { AppQueues } from "./queues";
import { scaleEcsWorkerToZero } from "./ecs-scale";
import type { WorkerMode } from "./worker-mode";

/** Was 30s — every tick costs multiple Redis commands per queue. */
const POLL_INTERVAL_MS = 60_000;
const IDLE_THRESHOLD_MS = 120_000;

export function startIdleShutdown(
  queues: AppQueues,
  getMode: () => Promise<WorkerMode>,
  onShutdown: () => Promise<void>,
): NodeJS.Timeout {
  let idleSince: number | null = null;

  const timer = setInterval(() => {
    void (async () => {
      const mode = await getMode();
      if (mode === "auto") {
        if (idleSince !== null) {
          log("info", "worker.idle-shutdown", "mode is auto — idle timer cleared");
          idleSince = null;
        }
        return;
      }
      if (mode === "off") {
        clearInterval(timer);
        log("info", "worker.idle-shutdown", "mode is off — shutting down");
        await scaleEcsWorkerToZero();
        await onShutdown();
        process.exit(0);
        return;
      }

      await checkAndMaybeShutdown(
        queues,
        () => {
          if (idleSince === null) {
            idleSince = Date.now();
            log("info", "worker.idle-shutdown", "queues empty — idle timer started", {
              thresholdMs: IDLE_THRESHOLD_MS,
            });
          } else if (Date.now() - idleSince >= IDLE_THRESHOLD_MS) {
            clearInterval(timer);
            log("info", "worker.idle-shutdown", "idle threshold reached — shutting down");
            void (async () => {
              await scaleEcsWorkerToZero();
              await onShutdown();
              process.exit(0);
            })();
          }
        },
        () => {
          if (idleSince !== null) {
            log("info", "worker.idle-shutdown", "queue activity detected — idle timer reset");
            idleSince = null;
          }
        },
      );
    })();
  }, POLL_INTERVAL_MS);

  return timer;
}

async function checkAndMaybeShutdown(
  queues: AppQueues,
  onIdle: () => void,
  onActive: () => void,
): Promise<void> {
  try {
    // Skip the legacy courier-tracking-poll queue — its work moved to sync-jobs,
    // and counting it every minute was pure Upstash spend.
    const liveQueues: Queue[] = [
      queues.webhookIngest,
      queues.syncJobs,
      queues.messageSend,
      queues.automations,
    ];
    const counts = await Promise.all(
      liveQueues.map((q) =>
        q.getJobCounts("waiting", "active", "delayed").then(
          (c) => (c.waiting ?? 0) + (c.active ?? 0) + (c.delayed ?? 0),
        ),
      ),
    );
    const total = counts.reduce((a, b) => a + b, 0);
    if (total === 0) onIdle();
    else onActive();
  } catch {
    // Redis blip — don't shut down on transient errors
  }
}
