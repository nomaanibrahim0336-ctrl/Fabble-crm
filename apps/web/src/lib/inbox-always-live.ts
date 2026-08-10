/**
 * Always-live inbox catch-up: enqueue a debounced inbox-sync when a message
 * is received or sent. Sleeps when quiet (no interval cron in always_live).
 */

import {
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  INBOX_SYNC_ACTIVITY_DEBOUNCE_MS,
  INBOX_SYNC_JOB_NAME,
  SYNC_JOB_OPTIONS,
  log,
  type InboxSyncJob,
} from "@fabble/shared";

import { getSyncJobsQueue } from "@/lib/queue";
import { createAdminClient } from "@/lib/supabase/server";
import { ensureWorkerAwake } from "@/lib/worker-wake";

/**
 * Fire-and-forget: if inbox_sync_mode is always_live, enqueue a debounced
 * inbox-sync catch-up and wake the worker. Swallows errors so callers never
 * fail a successful send/receive path because of this side effect.
 */
export async function enqueueInboxSyncOnActivity(): Promise<void> {
  try {
    const supabase = createAdminClient();
    const { data } = await supabase
      .from("automation_clock_settings")
      .select("inbox_sync_mode")
      .eq("id", true)
      .maybeSingle<{ inbox_sync_mode: string | null }>();

    const mode = data?.inbox_sync_mode ?? DEFAULT_AUTOMATION_CLOCK_SETTINGS.inbox_sync_mode;
    if (mode !== "always_live") {
      return;
    }

    const bucket = Math.floor(Date.now() / INBOX_SYNC_ACTIVITY_DEBOUNCE_MS);
    const job: InboxSyncJob = { kind: "inbox-sync", reason: "activity" };
    await getSyncJobsQueue().add(INBOX_SYNC_JOB_NAME, job, {
      ...SYNC_JOB_OPTIONS,
      jobId: `inbox-sync|activity|${bucket}`,
    });
    void ensureWorkerAwake({ reason: "inbox-sync-activity" }).catch(() => undefined);
  } catch (error) {
    log("warn", "inbox-always-live", "failed to enqueue activity inbox-sync", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
