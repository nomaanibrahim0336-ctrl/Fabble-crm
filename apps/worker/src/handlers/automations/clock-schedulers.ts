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
  DAILY_SUMMARY_CRON,
  DAILY_SUMMARY_JOB_NAME,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  FULFILLMENT_AUTOMATION_SWEEP_CRON,
  FULFILLMENT_AUTOMATION_SWEEP_JOB_NAME,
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
    .maybeSingle<AutomationClockSettings>();
  if (error || !data) {
    if (error) {
      log("warn", "worker.automations.clock", "failed to load clock settings; using defaults", {
        error: error.message,
      });
    }
    return { id: true, ...DEFAULT_AUTOMATION_CLOCK_SETTINGS };
  }
  return data;
}

/**
 * Upserts BullMQ repeatable scanners from `automation_clock_settings`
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

  if (settings.schedule_tick_enabled) {
    await automationsQueue.upsertJobScheduler(
      AUTOMATION_SCHEDULE_TICK_JOB_NAME,
      { pattern: AUTOMATION_SCHEDULE_TICK_CRON },
      { name: AUTOMATION_SCHEDULE_TICK_JOB_NAME, data: { kind: "automation-schedule-tick" } },
    );
  } else {
    try {
      await automationsQueue.removeJobScheduler(AUTOMATION_SCHEDULE_TICK_JOB_NAME);
    } catch {
      // already gone
    }
  }

  log("info", "worker.automations.clock", "schedulers applied", {
    noConfirmCron,
    cartCron,
    fulfillmentCron,
    strandedCron,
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
