/**
 * Idle-shutdown guard for "manual" / "sync-now" runs.
 *
 * When WORKER_MODE=manual the worker should stop itself after the queue has
 * been drained, so it doesn't burn ECS compute indefinitely. This module
 * polls all queues every `POLL_INTERVAL_MS`; when all counts have been zero
 * for `IDLE_THRESHOLD_MS` it exits cleanly with code 0 (ECS desired-count
 * stays 0 — the "stop" is handled by the caller via UpdateService before
 * starting the worker, and the worker exits naturally when done).
 *
 * In AUTO mode this module is not started (the worker should run forever).
 */

import type { Queue } from "bullmq";
import { log } from "@fabble/shared";
import type { AppQueues } from "./queues";

const POLL_INTERVAL_MS = 30_000;   // check every 30 s
const IDLE_THRESHOLD_MS = 120_000; // stop after 2 min of all queues empty

export function startIdleShutdown(queues: AppQueues, onShutdown: () => Promise<void>): NodeJS.Timeout {
  let idleSince: number | null = null;

  const timer = setInterval(() => {
    void checkAndMaybeShutdown(queues, onShutdown, () => {
      if (idleSince === null) {
        idleSince = Date.now();
        log("info", "worker.idle-shutdown", "queues empty — idle timer started", {
          thresholdMs: IDLE_THRESHOLD_MS,
        });
      } else if (Date.now() - idleSince >= IDLE_THRESHOLD_MS) {
        clearInterval(timer);
        log("info", "worker.idle-shutdown", "idle threshold reached — shutting down");
        void onShutdown().finally(() => process.exit(0));
      }
    }, () => {
      if (idleSince !== null) {
        log("info", "worker.idle-shutdown", "queue activity detected — idle timer reset");
        idleSince = null;
      }
    });
  }, POLL_INTERVAL_MS);

  return timer;
}

async function checkAndMaybeShutdown(
  queues: AppQueues,
  _onShutdown: () => Promise<void>,
  onIdle: () => void,
  onActive: () => void,
): Promise<void> {
  try {
    const counts = await Promise.all(
      Object.values(queues).map((q: Queue) =>
        q.getJobCounts("waiting", "active", "delayed").then((c) => c.waiting + c.active + c.delayed),
      ),
    );
    const total = counts.reduce((a, b) => a + b, 0);
    if (total === 0) {
      onIdle();
    } else {
      onActive();
    }
  } catch {
    // Redis blip — don't shut down on transient errors
  }
}
