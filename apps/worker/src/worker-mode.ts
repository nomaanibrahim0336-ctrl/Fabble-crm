import { log } from "@fabble/shared";

import { getServiceClient } from "./supabase";

export type WorkerMode = "auto" | "manual" | "off";

/** Fallback when `worker_settings` is unreachable (local dev). */
function modeFromEnv(): WorkerMode {
  const raw = process.env.WORKER_MODE?.toLowerCase();
  if (raw === "auto" || raw === "manual" || raw === "off") return raw;
  return "manual";
}

/**
 * Reads the dashboard-selected mode from Supabase (`worker_settings.mode`).
 * Falls back to `WORKER_MODE` env when the row is missing or the query fails.
 */
export async function fetchWorkerMode(): Promise<WorkerMode> {
  try {
    const supabase = getServiceClient();
    const { data, error } = await supabase
      .from("worker_settings")
      .select("mode")
      .eq("id", true)
      .maybeSingle<{ mode: string }>();
    if (error) {
      log("warn", "worker.mode", "failed to load worker_settings, using env", { error: error.message });
      return modeFromEnv();
    }
    const mode = data?.mode;
    if (mode === "auto" || mode === "manual" || mode === "off") return mode;
    return modeFromEnv();
  } catch (err) {
    log("warn", "worker.mode", "worker_settings unavailable, using env", {
      error: err instanceof Error ? err.message : String(err),
    });
    return modeFromEnv();
  }
}
