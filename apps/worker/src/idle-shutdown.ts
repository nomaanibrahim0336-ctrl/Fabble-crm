/**
 * Idle-shutdown for Auto / Manual runs.
 *
 * Polls queue depth and the dashboard mode in Supabase.
 *
 * - `off`: shut down (and scale ECS to 0) — only where a wake backend exists.
 * - `auto` / `manual`: when queues stay empty for `IDLE_THRESHOLD_MS`,
 *   scale ECS to 0 and exit. Auto still processes jobs — the web app wakes
 *   the worker on enqueue (and via the Vercel cron tick). Keeping Auto
 *   always-on was what burned Upstash free-tier command quota in a day.
 *
 * NOTE ON RELEVANCE: this whole mechanism exists to save money that is no
 * longer being spent. It was built for Upstash's 500k-command/month quota
 * plus per-second ECS Fargate billing. The worker now runs on an Oracle
 * Always Free VM alongside a self-hosted Redis: no command metering, and the
 * box costs the same idle or busy. Every exit path below is therefore
 * gated on `canWakeAfterIdleExit()`, which is false in that deployment, so
 * the worker correctly stays up. Kept rather than deleted because it is
 * still correct for a metered/scale-to-zero host, should one come back.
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

/** True when something can bring this process back after a clean exit. */
function canWakeAfterIdleExit(): boolean {
  if (process.env.WORKER_ALLOW_IDLE_EXIT === "1") return true;
  const ecs = Boolean(process.env.AWS_REGION && process.env.ECS_CLUSTER && process.env.ECS_SERVICE);
  const httpWake = Boolean(process.env.WORKER_WAKE_URL?.trim());
  return ecs || httpWake;
}

export function startIdleShutdown(
  queues: AppQueues,
  getMode: () => Promise<WorkerMode>,
  onShutdown: () => Promise<void>,
): NodeJS.Timeout {
  let idleSince: number | null = null;
  let warnedNoWake = false;

  const timer = setInterval(() => {
    void (async () => {
      const mode = await getMode();
      if (mode === "off") {
        // Same wake-guard the idle path below uses, and for a sharper reason.
        // On a host that restarts the process automatically -- the Oracle VM's
        // systemd unit is `Restart=always` / `RestartSec=5` -- exiting here
        // with nothing able to *stop* us re-reading `off` on the next boot is
        // an infinite crash-restart loop: start, poll, see `off`, exit,
        // restart 5s later, repeat. It is only recoverable over SSH or by
        // editing worker_settings directly. Under ECS this was safe, because
        // scaling the service to 0 genuinely stopped the task; there is no
        // such backstop once the worker is a plain long-running service.
        if (!canWakeAfterIdleExit()) {
          if (!warnedNoWake) {
            warnedNoWake = true;
            log(
              "warn",
              "worker.idle-shutdown",
              "mode is off but staying up — no ECS/WORKER_WAKE_URL, so exiting would just restart-loop. Stop the service instead.",
              { mode },
            );
          }
          return;
        }
        clearInterval(timer);
        log("info", "worker.idle-shutdown", "mode is off — shutting down");
        await scaleEcsWorkerToZero();
        await onShutdown();
        process.exit(0);
        return;
      }

      // auto + manual both sleep when idle (Upstash thrift). Web wake / Sync Now /
      // cron bring the service back when work appears — but only if a wake
      // backend exists. Without ECS / WORKER_WAKE_URL, exiting would leave
      // schedules stranded until a manual redeploy.
      await checkAndMaybeShutdown(
        queues,
        () => {
          if (idleSince === null) {
            idleSince = Date.now();
            log("info", "worker.idle-shutdown", "queues empty — idle timer started", {
              thresholdMs: IDLE_THRESHOLD_MS,
              mode,
            });
          } else if (Date.now() - idleSince >= IDLE_THRESHOLD_MS) {
            if (!canWakeAfterIdleExit()) {
              if (!warnedNoWake) {
                warnedNoWake = true;
                log(
                  "warn",
                  "worker.idle-shutdown",
                  "idle but staying up — no ECS/WORKER_WAKE_URL; would not restart after exit",
                  { mode },
                );
              }
              idleSince = null;
              return;
            }
            clearInterval(timer);
            log("info", "worker.idle-shutdown", "idle threshold reached — shutting down", { mode });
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
