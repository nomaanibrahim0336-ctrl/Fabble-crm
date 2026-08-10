/**
 * Always-live + activity sync helpers for the web app.
 * Swallows errors so primary request paths never fail because of a side effect.
 */

import {
  COURIER_TRACKING_POLL_JOB_NAME,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  INBOX_SYNC_JOB_NAME,
  META_INSIGHTS_SYNC_JOB_NAME,
  SHOPIFY_SYNC_JOB_NAME,
  SYNC_ACTIVITY_DEBOUNCE_MS,
  SYNC_JOB_OPTIONS,
  log,
  type CourierTrackingPollJob,
  type InboxSyncJob,
  type MetaInsightsScanJob,
  type ShopifySyncJob,
} from "@fabble/shared";

import { getSyncJobsQueue } from "@/lib/queue";
import { createAdminClient } from "@/lib/supabase/server";
import { ensureWorkerAwake } from "@/lib/worker-wake";

type ModeColumn = "inbox_sync_mode" | "courier_sync_mode" | "shopify_sync_mode";

async function readSyncMode(column: ModeColumn): Promise<string> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("automation_clock_settings")
    .select(column)
    .eq("id", true)
    .maybeSingle<Record<string, string | null>>();
  const fallback = DEFAULT_AUTOMATION_CLOCK_SETTINGS[column];
  return data?.[column] ?? fallback;
}

async function enqueueDebounced(
  jobName: string,
  job: InboxSyncJob | CourierTrackingPollJob | ShopifySyncJob | MetaInsightsScanJob,
  wakeReason: string,
): Promise<void> {
  const bucket = Math.floor(Date.now() / SYNC_ACTIVITY_DEBOUNCE_MS);
  await getSyncJobsQueue().add(jobName, job, {
    ...SYNC_JOB_OPTIONS,
    jobId: `${jobName}|activity|${bucket}`,
  });
  void ensureWorkerAwake({ reason: wakeReason }).catch(() => undefined);
}

/** Inbox: stranded WhatsApp/ManyChat catch-up when a message is received or sent. */
export async function enqueueInboxSyncOnActivity(): Promise<void> {
  try {
    if ((await readSyncMode("inbox_sync_mode")) !== "always_live") return;
    const job: InboxSyncJob = { kind: "inbox-sync", reason: "activity" };
    await enqueueDebounced(INBOX_SYNC_JOB_NAME, job, "inbox-sync-activity");
  } catch (error) {
    log("warn", "sync-always-live", "failed to enqueue activity inbox-sync", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Courier: tracking poll when a CN is booked or a courier webhook arrives. */
export async function enqueueCourierSyncOnActivity(): Promise<void> {
  try {
    if ((await readSyncMode("courier_sync_mode")) !== "always_live") return;
    const job: CourierTrackingPollJob = { kind: "courier-tracking-poll", reason: "activity" };
    await enqueueDebounced(COURIER_TRACKING_POLL_JOB_NAME, job, "courier-sync-activity");
  } catch (error) {
    log("warn", "sync-always-live", "failed to enqueue activity courier poll", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Shopify: stranded webhook catch-up when a Shopify webhook arrives. */
export async function enqueueShopifySyncOnActivity(): Promise<void> {
  try {
    if ((await readSyncMode("shopify_sync_mode")) !== "always_live") return;
    const job: ShopifySyncJob = { kind: "shopify-sync", reason: "activity" };
    await enqueueDebounced(SHOPIFY_SYNC_JOB_NAME, job, "shopify-sync-activity");
  } catch (error) {
    log("warn", "sync-always-live", "failed to enqueue activity shopify-sync", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Meta Ads: immediate insights refresh after pause/resume (or budget change).
 * Not gated by a sync mode — campaign control should refresh results promptly;
 * the twice-daily schedule covers idle results pulls.
 */
export async function enqueueMetaInsightsOnCampaignActivity(): Promise<void> {
  try {
    const job: MetaInsightsScanJob = { kind: "meta-insights-scan", reason: "activity" };
    await enqueueDebounced(META_INSIGHTS_SYNC_JOB_NAME, job, "meta-insights-activity");
  } catch (error) {
    log("warn", "sync-always-live", "failed to enqueue activity meta insights", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
