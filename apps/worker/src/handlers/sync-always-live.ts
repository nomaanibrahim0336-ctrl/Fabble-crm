import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  COURIER_TRACKING_POLL_JOB_NAME,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  INBOX_SYNC_JOB_NAME,
  SHOPIFY_SYNC_JOB_NAME,
  SYNC_ACTIVITY_DEBOUNCE_MS,
  SYNC_JOB_OPTIONS,
  log,
  type CourierTrackingPollJob,
  type InboxSyncJob,
  type ShopifySyncJob,
  type SyncQueueJob,
} from "@fabble/shared";

import { loadAutomationClockSettings } from "./automations/clock-schedulers";

async function enqueueDebounced(
  syncJobsQueue: Queue<SyncQueueJob>,
  jobName: string,
  job: InboxSyncJob | CourierTrackingPollJob | ShopifySyncJob,
): Promise<void> {
  const bucket = Math.floor(Date.now() / SYNC_ACTIVITY_DEBOUNCE_MS);
  await syncJobsQueue.add(jobName, job, {
    ...SYNC_JOB_OPTIONS,
    jobId: `${jobName}|activity|${bucket}`,
  });
}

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
    if (settings.inbox_sync_mode !== "always_live") return;
    const job: InboxSyncJob = { kind: "inbox-sync", reason: "activity" };
    await enqueueDebounced(syncJobsQueue, INBOX_SYNC_JOB_NAME, job);
  } catch (error) {
    log("warn", "worker.sync-always-live", "failed to enqueue activity inbox-sync", {
      error: error instanceof Error ? error.message : String(error),
      defaultMode: DEFAULT_AUTOMATION_CLOCK_SETTINGS.inbox_sync_mode,
    });
  }
}

/** Courier poll after auto-book / worker-side booking activity. */
export async function enqueueCourierSyncOnActivity(
  supabase: SupabaseClient,
  syncJobsQueue: Queue<SyncQueueJob>,
): Promise<void> {
  try {
    const settings = await loadAutomationClockSettings(supabase);
    if (settings.courier_sync_mode !== "always_live") return;
    const job: CourierTrackingPollJob = { kind: "courier-tracking-poll", reason: "activity" };
    await enqueueDebounced(syncJobsQueue, COURIER_TRACKING_POLL_JOB_NAME, job);
  } catch (error) {
    log("warn", "worker.sync-always-live", "failed to enqueue activity courier poll", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Shopify stranded catch-up (worker-side, if needed). */
export async function enqueueShopifySyncOnActivity(
  supabase: SupabaseClient,
  syncJobsQueue: Queue<SyncQueueJob>,
): Promise<void> {
  try {
    const settings = await loadAutomationClockSettings(supabase);
    if (settings.shopify_sync_mode !== "always_live") return;
    const job: ShopifySyncJob = { kind: "shopify-sync", reason: "activity" };
    await enqueueDebounced(syncJobsQueue, SHOPIFY_SYNC_JOB_NAME, job);
  } catch (error) {
    log("warn", "worker.sync-always-live", "failed to enqueue activity shopify-sync", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
