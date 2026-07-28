/**
 * Wake the ECS worker when jobs are waiting — the Upstash-friendly ops model.
 *
 * Idle BullMQ workers burn Redis commands even with no work. Free-tier Upstash
 * (500k cmds/month) cannot survive Auto "always-on". Instead:
 *
 * - Mode `auto`: scale to 0 when idle; wake to 1 when a job is enqueued (or
 *   when the periodic cron tick runs for scheduled jobs).
 * - Mode `manual`: wake only via Sync Now (no automatic wake).
 * - Mode `off`: never wake; jobs sit in Redis until the mode changes.
 *
 * Debounced so a webhook burst does not spam UpdateService.
 */

import { log } from "@fabble/shared";

import { getWorkerStatus, setWorkerDesiredCount } from "@/lib/aws/ecs";
import { createAdminClient } from "@/lib/supabase/server";

export type WorkerWakeMode = "auto" | "manual" | "off";

interface WorkerWakeGlobal {
  __fabbleWorkerWakeInFlight?: Promise<void> | null;
  __fabbleWorkerWakeLastAt?: number;
}

const globalRef = globalThis as unknown as WorkerWakeGlobal;

/** Skip another ECS UpdateService if we woke (or tried) this recently. */
const WAKE_DEBOUNCE_MS = 45_000;

async function readWorkerMode(): Promise<WorkerWakeMode> {
  try {
    const supabase = createAdminClient();
    const { data } = await supabase
      .from("worker_settings")
      .select("mode")
      .eq("id", true)
      .maybeSingle<{ mode: string }>();
    if (data?.mode === "auto" || data?.mode === "manual" || data?.mode === "off") {
      return data.mode;
    }
  } catch (err) {
    log("warn", "worker.wake", "failed to read worker_settings", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return "manual";
}

/**
 * Scale the worker to 1 when mode is `auto` (or when `force` is set for Sync Now /
 * cron). No-ops for `manual`/`off` unless forced. Failures are logged only —
 * enqueue must never fail because ECS wake failed.
 */
export async function ensureWorkerAwake(opts?: {
  reason?: string;
  /** Bypass mode gate (Sync Now / cron tick). Still respects debounce unless `force` + ignoreDebounce. */
  force?: boolean;
  ignoreDebounce?: boolean;
}): Promise<{ woke: boolean; reason: string }> {
  const reason = opts?.reason ?? "enqueue";
  const force = opts?.force === true;

  const mode = await readWorkerMode();
  if (!force && mode !== "auto") {
    return { woke: false, reason: `mode=${mode}` };
  }
  if (mode === "off" && force) {
    // Cron must not start a worker the operator explicitly turned off.
    return { woke: false, reason: "mode=off" };
  }

  const lastAt = globalRef.__fabbleWorkerWakeLastAt ?? 0;
  if (!opts?.ignoreDebounce && Date.now() - lastAt < WAKE_DEBOUNCE_MS) {
    return { woke: false, reason: "debounced" };
  }

  if (globalRef.__fabbleWorkerWakeInFlight) {
    await globalRef.__fabbleWorkerWakeInFlight.catch(() => undefined);
    return { woke: false, reason: "coalesced" };
  }

  const run = (async (): Promise<{ woke: boolean; reason: string }> => {
    try {
      const status = await getWorkerStatus();
      if (!status.configured) {
        log("info", "worker.wake", "ECS not configured — skip wake", { reason, mode });
        return { woke: false, reason: "ecs-not-configured" };
      }
      if (status.desiredCount >= 1 || status.running) {
        globalRef.__fabbleWorkerWakeLastAt = Date.now();
        return { woke: false, reason: "already-up" };
      }
      await setWorkerDesiredCount(1);
      globalRef.__fabbleWorkerWakeLastAt = Date.now();
      log("info", "worker.wake", "scaled worker to 1", { reason, mode });
      return { woke: true, reason };
    } catch (err) {
      log("error", "worker.wake", "failed to wake worker", {
        reason,
        error: err instanceof Error ? err.message : String(err),
      });
      return { woke: false, reason: "error" };
    }
  })();

  globalRef.__fabbleWorkerWakeInFlight = run.then(() => undefined);
  try {
    return await run;
  } finally {
    globalRef.__fabbleWorkerWakeInFlight = null;
  }
}
