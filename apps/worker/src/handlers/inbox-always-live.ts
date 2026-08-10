import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  INBOX_SYNC_ACTIVITY_DEBOUNCE_MS,
  INBOX_SYNC_JOB_NAME,
  SYNC_JOB_OPTIONS,
  log,
  type InboxSyncJob,
  type SyncQueueJob,
} from "@fabble/shared";

import { loadAutomationClockSettings } from "./automations/clock-schedulers";

/**
 * Enqueues a debounced inbox-sync catch-up when messaging activity happens
 * (outbound send from the worker). No-ops unless clock mode is always_live.
 */
export async function enqueueInboxSyncOnActivity(
  supabase: SupabaseClient,
  syncJobsQueue: Queue<SyncQueueJob>,
): Promise<void> {
  try {
    const settings = await loadAutomationClockSettings(supabase);
    if (settings.inbox_sync_mode !== "always_live") {
      return;
    }
    const bucket = Math.floor(Date.now() / INBOX_SYNC_ACTIVITY_DEBOUNCE_MS);
    const job: InboxSyncJob = { kind: "inbox-sync", reason: "activity" };
    await syncJobsQueue.add(INBOX_SYNC_JOB_NAME, job, {
      ...SYNC_JOB_OPTIONS,
      jobId: `inbox-sync|activity|${bucket}`,
    });
  } catch (error) {
    log("warn", "worker.inbox-always-live", "failed to enqueue activity inbox-sync", {
      error: error instanceof Error ? error.message : String(error),
      defaultMode: DEFAULT_AUTOMATION_CLOCK_SETTINGS.inbox_sync_mode,
    });
  }
}
