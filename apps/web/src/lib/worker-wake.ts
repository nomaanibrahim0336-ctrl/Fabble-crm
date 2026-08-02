/**
 * Wake the background worker when jobs are waiting — the Upstash-friendly ops model.
 *
 * Idle BullMQ workers burn Redis commands even with no work. Free-tier Upstash
 * (500k cmds/month) cannot survive Auto "always-on". Instead:
 *
 * - Mode `auto`: scale to 0 when idle; wake to 1 when a job is enqueued (or
 *   when the periodic cron tick runs for scheduled jobs).
 * - Mode `manual`: wake only via Sync Now (no automatic wake).
 * - Mode `off`: never wake; jobs sit in Redis until the mode changes.
 *
 * Wake backends (first match wins):
 * 1. AWS ECS (`ECS_CLUSTER` + `ECS_SERVICE`) — scale desired count 0→1
 * 2. HTTP wake (`WORKER_WAKE_URL`) — Railway / generic redeploy or wake hook
 *
 * Debounced so a webhook burst does not spam UpdateService / wake hooks.
 */

import { log } from "@fabble/shared";

import { getWorkerStatus, setWorkerDesiredCount } from "@/lib/aws/ecs";
import { createAdminClient } from "@/lib/supabase/server";

export type WorkerWakeMode = "auto" | "manual" | "off";
export type WorkerWakeBackend = "ecs" | "http" | "none";

interface WorkerWakeGlobal {
  __fabbleWorkerWakeInFlight?: Promise<void> | null;
  __fabbleWorkerWakeLastAt?: number;
}

const globalRef = globalThis as unknown as WorkerWakeGlobal;

/** Skip another wake if we woke (or tried) this recently. */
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

export function resolveWorkerWakeBackend(): WorkerWakeBackend {
  const ecs = getWorkerStatusConfiguredSync();
  if (ecs) return "ecs";
  if (process.env.WORKER_WAKE_URL?.trim()) return "http";
  return "none";
}

/** Cheap sync check — mirrors getEcsConfigFromEnv without importing status. */
function getWorkerStatusConfiguredSync(): boolean {
  return Boolean(process.env.AWS_REGION && process.env.ECS_CLUSTER && process.env.ECS_SERVICE);
}

async function wakeViaHttp(reason: string): Promise<{ woke: boolean; reason: string }> {
  const url = process.env.WORKER_WAKE_URL?.trim();
  if (!url) return { woke: false, reason: "http-wake-not-configured" };

  const headers: Record<string, string> = { "User-Agent": "fabble-crm-worker-wake" };
  const token = process.env.WORKER_WAKE_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const method = (process.env.WORKER_WAKE_METHOD?.trim().toUpperCase() || "POST") as "GET" | "POST";
  const res = await fetch(url, {
    method,
    headers,
    // Railway deploy hooks ignore body; keep empty.
    body: method === "POST" ? "{}" : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`WORKER_WAKE_URL returned HTTP ${res.status}`);
  }
  log("info", "worker.wake", "http wake succeeded", { reason, status: res.status });
  return { woke: true, reason: `http:${reason}` };
}

async function wakeViaEcs(reason: string, mode: WorkerWakeMode): Promise<{ woke: boolean; reason: string }> {
  const status = await getWorkerStatus();
  if (!status.configured) {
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
}

/**
 * Scale/wake the worker when mode is `auto` (or when `force` is set for Sync Now /
 * cron). No-ops for `manual`/`off` unless forced. Failures are logged only —
 * enqueue must never fail because wake failed.
 */
export async function ensureWorkerAwake(opts?: {
  reason?: string;
  /** Bypass mode gate (Sync Now / cron tick). Still respects debounce unless `force` + ignoreDebounce. */
  force?: boolean;
  ignoreDebounce?: boolean;
}): Promise<{ woke: boolean; reason: string; backend: WorkerWakeBackend }> {
  const reason = opts?.reason ?? "enqueue";
  const force = opts?.force === true;
  const backend = resolveWorkerWakeBackend();

  const mode = await readWorkerMode();
  if (!force && mode !== "auto") {
    return { woke: false, reason: `mode=${mode}`, backend };
  }
  if (mode === "off" && force) {
    // Cron must not start a worker the operator explicitly turned off.
    return { woke: false, reason: "mode=off", backend };
  }

  const lastAt = globalRef.__fabbleWorkerWakeLastAt ?? 0;
  if (!opts?.ignoreDebounce && Date.now() - lastAt < WAKE_DEBOUNCE_MS) {
    return { woke: false, reason: "debounced", backend };
  }

  if (globalRef.__fabbleWorkerWakeInFlight) {
    await globalRef.__fabbleWorkerWakeInFlight.catch(() => undefined);
    return { woke: false, reason: "coalesced", backend };
  }

  const run = (async (): Promise<{ woke: boolean; reason: string }> => {
    try {
      if (backend === "ecs") {
        return await wakeViaEcs(reason, mode);
      }
      if (backend === "http") {
        const result = await wakeViaHttp(reason);
        globalRef.__fabbleWorkerWakeLastAt = Date.now();
        return result;
      }
      log("warn", "worker.wake", "no wake backend configured (ECS or WORKER_WAKE_URL)", {
        reason,
        mode,
      });
      return { woke: false, reason: "no-wake-backend" };
    } catch (err) {
      log("error", "worker.wake", "failed to wake worker", {
        reason,
        backend,
        error: err instanceof Error ? err.message : String(err),
      });
      return { woke: false, reason: "error" };
    }
  })();

  globalRef.__fabbleWorkerWakeInFlight = run.then(() => undefined);
  try {
    const result = await run;
    return { ...result, backend };
  } finally {
    globalRef.__fabbleWorkerWakeInFlight = null;
  }
}
