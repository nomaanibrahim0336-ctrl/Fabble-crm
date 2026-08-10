import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AUTOMATION_CLOCK_RELOAD_JOB_NAME,
  AUTOMATION_NO_CONFIRMATION_SCAN_CRON,
  AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME,
  AUTOMATION_SCHEDULE_TICK_CRON,
  AUTOMATION_SCHEDULE_TICK_JOB_NAME,
  CART_ABANDONED_SCAN_CRON,
  CART_ABANDONED_SCAN_JOB_NAME,
  COURIER_TRACKING_POLL_CRON,
  COURIER_TRACKING_POLL_JOB_NAME,
  DAILY_SUMMARY_CRON,
  DAILY_SUMMARY_JOB_NAME,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  FULFILLMENT_AUTOMATION_SWEEP_CRON,
  FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME,
  INBOX_SYNC_CRON,
  INBOX_SYNC_JOB_NAME,
  META_INSIGHTS_SYNC_AM_SCHEDULER,
  META_INSIGHTS_SYNC_CRON,
  META_INSIGHTS_SYNC_JOB_NAME,
  META_INSIGHTS_SYNC_PM_SCHEDULER,
  RECONCILE_SCAN_CRON,
  RECONCILE_SCAN_JOB_NAME,
  SHOPIFY_SYNC_JOB_NAME,
  STRANDED_WEBHOOK_SWEEP_CRON,
  STRANDED_WEBHOOK_SWEEP_JOB_NAME,
  dailyLocalTimeToUtcCron,
  log,
  minutesToCronPattern,
  type AutomationClockSettings,
  type AutomationQueueJob,
  type SyncQueueJob,
} from "@fabble/shared";

export async function loadAutomationClockSettings(
  supabase: SupabaseClient,
): Promise<AutomationClockSettings> {
  const { data, error } = await supabase
    .from("automation_clock_settings")
    .select("*")
    .eq("id", true)
    .maybeSingle<Partial<AutomationClockSettings>>();
  if (error || !data) {
    if (error) {
      log("warn", "worker.automations.clock", "failed to load clock settings; using defaults", {
        error: error.message,
      });
    }
    return { id: true, ...DEFAULT_AUTOMATION_CLOCK_SETTINGS };
  }
  return { id: true, ...DEFAULT_AUTOMATION_CLOCK_SETTINGS, ...data };
}

function syncMode(value: string | undefined): "interval" | "always_live" {
  return value === "interval" ? "interval" : "always_live";
}

async function removeScheduler(queue: Queue, name: string): Promise<void> {
  try {
    await queue.removeJobScheduler(name);
  } catch {
    // already gone
  }
}

/**
 * Upserts BullMQ repeatable scanners + data-sync jobs from `automation_clock_settings`
 * (falls back to hard-coded crons when the table is missing).
 */
export async function applyAutomationClockSchedulers(
  automationsQueue: Queue<AutomationQueueJob>,
  syncJobsQueue: Queue<SyncQueueJob>,
  settings: AutomationClockSettings,
): Promise<void> {
  const noConfirmCron = minutesToCronPattern(Number(settings.no_confirmation_scan_minutes));
  const cartCron = minutesToCronPattern(Number(settings.abandoned_cart_scan_minutes));
  const fulfillmentCron = minutesToCronPattern(Number(settings.fulfillment_sweep_minutes));
  const strandedCron = minutesToCronPattern(Number(settings.stranded_webhook_sweep_minutes));

  const courierMode = syncMode(settings.courier_sync_mode);
  const courierCron =
    courierMode === "interval" ? minutesToCronPattern(Number(settings.courier_poll_minutes)) : null;

  const inboxMode = syncMode(settings.inbox_sync_mode);
  const inboxCron =
    inboxMode === "interval" ? minutesToCronPattern(Number(settings.inbox_sync_minutes)) : null;

  const shopifyMode = syncMode(settings.shopify_sync_mode);
  const shopifyCron =
    shopifyMode === "interval"
      ? dailyLocalTimeToUtcCron(
          settings.shopify_reconcile_time || DEFAULT_AUTOMATION_CLOCK_SETTINGS.shopify_reconcile_time,
          settings.shopify_reconcile_timezone || "UTC",
        )
      : null;

  const metaTz = settings.meta_insights_timezone || DEFAULT_AUTOMATION_CLOCK_SETTINGS.meta_insights_timezone;
  const metaCron1 = dailyLocalTimeToUtcCron(
    settings.meta_insights_time_1 || DEFAULT_AUTOMATION_CLOCK_SETTINGS.meta_insights_time_1,
    metaTz,
  );
  const metaCron2 = dailyLocalTimeToUtcCron(
    settings.meta_insights_time_2 || DEFAULT_AUTOMATION_CLOCK_SETTINGS.meta_insights_time_2,
    metaTz,
  );

  const dailyCron = dailyLocalTimeToUtcCron(
    settings.daily_summary_time || DEFAULT_AUTOMATION_CLOCK_SETTINGS.daily_summary_time,
    settings.daily_summary_timezone || "UTC",
  );

  await automationsQueue.upsertJobScheduler(
    AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME,
    { pattern: noConfirmCron || AUTOMATION_NO_CONFIRMATION_SCAN_CRON },
    { name: AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME, data: { kind: "automation-no-confirmation-scan" } },
  );

  await automationsQueue.upsertJobScheduler(
    CART_ABANDONED_SCAN_JOB_NAME,
    { pattern: cartCron || CART_ABANDONED_SCAN_CRON },
    { name: CART_ABANDONED_SCAN_JOB_NAME, data: { kind: "cart-abandoned-scan" } },
  );

  await automationsQueue.upsertJobScheduler(
    FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME,
    { pattern: fulfillmentCron || FULFILLMENT_AUTOMATION_SWEEP_CRON },
    { name: FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME, data: { kind: "fulfillment-automation-sweep" } },
  );

  await automationsQueue.upsertJobScheduler(
    DAILY_SUMMARY_JOB_NAME,
    { pattern: dailyCron || DAILY_SUMMARY_CRON },
    { name: DAILY_SUMMARY_JOB_NAME, data: { kind: "daily-summary" } },
  );

  await syncJobsQueue.upsertJobScheduler(
    STRANDED_WEBHOOK_SWEEP_JOB_NAME,
    { pattern: strandedCron || STRANDED_WEBHOOK_SWEEP_CRON },
    { name: STRANDED_WEBHOOK_SWEEP_JOB_NAME, data: { kind: "stranded-webhook-sweep" } },
  );

  if (courierMode === "interval") {
    await syncJobsQueue.upsertJobScheduler(
      COURIER_TRACKING_POLL_JOB_NAME,
      { pattern: courierCron || COURIER_TRACKING_POLL_CRON },
      { name: COURIER_TRACKING_POLL_JOB_NAME, data: { kind: "courier-tracking-poll", reason: "interval" } },
    );
  } else {
    await removeScheduler(syncJobsQueue, COURIER_TRACKING_POLL_JOB_NAME);
  }

  // Twice-daily Meta insights (results data). Pause/resume refreshes immediately via activity enqueue.
  await removeScheduler(syncJobsQueue, META_INSIGHTS_SYNC_JOB_NAME);
  await syncJobsQueue.upsertJobScheduler(
    META_INSIGHTS_SYNC_AM_SCHEDULER,
    { pattern: metaCron1 || META_INSIGHTS_SYNC_CRON },
    { name: META_INSIGHTS_SYNC_JOB_NAME, data: { kind: "meta-insights-scan", reason: "interval" } },
  );
  await syncJobsQueue.upsertJobScheduler(
    META_INSIGHTS_SYNC_PM_SCHEDULER,
    { pattern: metaCron2 || META_INSIGHTS_SYNC_CRON },
    { name: META_INSIGHTS_SYNC_JOB_NAME, data: { kind: "meta-insights-scan", reason: "interval" } },
  );

  if (shopifyMode === "interval") {
    await syncJobsQueue.upsertJobScheduler(
      RECONCILE_SCAN_JOB_NAME,
      { pattern: shopifyCron || RECONCILE_SCAN_CRON },
      { name: RECONCILE_SCAN_JOB_NAME, data: { kind: "reconcile-scan", reason: "interval" } },
    );
    await removeScheduler(syncJobsQueue, SHOPIFY_SYNC_JOB_NAME);
  } else {
    await removeScheduler(syncJobsQueue, RECONCILE_SCAN_JOB_NAME);
    // always_live: no idle cron; activity enqueues shopify-sync
  }

  if (inboxMode === "interval") {
    await syncJobsQueue.upsertJobScheduler(
      INBOX_SYNC_JOB_NAME,
      { pattern: inboxCron || INBOX_SYNC_CRON },
      { name: INBOX_SYNC_JOB_NAME, data: { kind: "inbox-sync", reason: "interval" } },
    );
  } else {
    await removeScheduler(syncJobsQueue, INBOX_SYNC_JOB_NAME);
  }

  if (settings.schedule_tick_enabled) {
    await automationsQueue.upsertJobScheduler(
      AUTOMATION_SCHEDULE_TICK_JOB_NAME,
      { pattern: AUTOMATION_SCHEDULE_TICK_CRON },
      { name: AUTOMATION_SCHEDULE_TICK_JOB_NAME, data: { kind: "automation-schedule-tick" } },
    );
  } else {
    await removeScheduler(automationsQueue, AUTOMATION_SCHEDULE_TICK_JOB_NAME);
  }

  log("info", "worker.automations.clock", "schedulers applied", {
    noConfirmCron,
    cartCron,
    fulfillmentCron,
    strandedCron,
    courierMode,
    courierCron,
    metaCron1,
    metaCron2,
    shopifyMode,
    shopifyCron,
    inboxMode,
    inboxCron,
    dailyCron,
    scheduleTick: settings.schedule_tick_enabled,
  });
}

export async function reloadAutomationClockSchedulers(
  supabase: SupabaseClient,
  automationsQueue: Queue<AutomationQueueJob>,
  syncJobsQueue: Queue<SyncQueueJob>,
): Promise<void> {
  const settings = await loadAutomationClockSettings(supabase);
  await applyAutomationClockSchedulers(automationsQueue, syncJobsQueue, settings);
}

export { AUTOMATION_CLOCK_RELOAD_JOB_NAME };
