import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AUTOMATION_CLOCK_INTERVAL_MINUTES,
  AUTOMATION_JOB_OPTIONS,
  AUTOMATION_SYNC_INTERVAL_MINUTES,
  AUTOMATION_SYNC_MODES,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  isValidHhMm,
  type AutomationClockSettings,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getAutomationsQueue } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const RELATION_DOES_NOT_EXIST = "42P01";

const scannerInterval = z.number().int().refine(
  (n) => (AUTOMATION_CLOCK_INTERVAL_MINUTES as readonly number[]).includes(n),
  { message: "Scanner interval must be one of 5, 10, 15, 30, 60." },
);

const syncInterval = z.number().int().refine(
  (n) => (AUTOMATION_SYNC_INTERVAL_MINUTES as readonly number[]).includes(n),
  { message: "Sync interval must be one of 15, 30, 60, 180, 360, 720, 1440." },
);

const syncMode = z.enum(AUTOMATION_SYNC_MODES);

const patchSchema = z.object({
  no_confirmation_scan_minutes: scannerInterval.optional(),
  abandoned_cart_scan_minutes: scannerInterval.optional(),
  fulfillment_sweep_minutes: scannerInterval.optional(),
  stranded_webhook_sweep_minutes: scannerInterval.optional(),
  daily_summary_time: z.string().optional(),
  daily_summary_timezone: z.string().min(1).optional(),
  schedule_tick_enabled: z.boolean().optional(),
  courier_sync_mode: syncMode.optional(),
  courier_poll_minutes: syncInterval.optional(),
  meta_insights_minutes: syncInterval.optional(),
  meta_insights_time_1: z.string().optional(),
  meta_insights_time_2: z.string().optional(),
  meta_insights_timezone: z.string().min(1).optional(),
  shopify_sync_mode: syncMode.optional(),
  shopify_reconcile_time: z.string().optional(),
  shopify_reconcile_timezone: z.string().min(1).optional(),
  inbox_sync_mode: syncMode.optional(),
  inbox_sync_minutes: syncInterval.optional(),
});

function mergeClockSettings(row: Partial<AutomationClockSettings> | null): AutomationClockSettings {
  return { id: true, ...DEFAULT_AUTOMATION_CLOCK_SETTINGS, ...(row ?? {}) };
}

/**
 * GET /api/settings/automation-clock — singleton scanner + data-sync intervals.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data, error } = await supabase
    .from("automation_clock_settings")
    .select("*")
    .eq("id", true)
    .maybeSingle<Partial<AutomationClockSettings>>();
  if (error) {
    if (error.code === RELATION_DOES_NOT_EXIST) {
      return NextResponse.json({
        settings: mergeClockSettings(null),
        migration_required: true,
      });
    }
    return apiError(500, "DB_ERROR", error.message);
  }
  if (!data) {
    return NextResponse.json({
      settings: mergeClockSettings(null),
      migration_required: true,
    });
  }
  return NextResponse.json({ settings: mergeClockSettings(data), migration_required: false });
}

/**
 * PATCH /api/settings/automation-clock — owner/manager; enqueues worker reload.
 */
export async function PATCH(request: Request) {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid body.");
  }
  if (Object.keys(parsed.data).length === 0) {
    return apiError(400, "INVALID_BODY", "No fields provided.");
  }
  if (parsed.data.daily_summary_time != null && !isValidHhMm(parsed.data.daily_summary_time)) {
    return apiError(400, "INVALID_BODY", "daily_summary_time must be HH:MM.");
  }
  if (parsed.data.shopify_reconcile_time != null && !isValidHhMm(parsed.data.shopify_reconcile_time)) {
    return apiError(400, "INVALID_BODY", "shopify_reconcile_time must be HH:MM.");
  }
  if (parsed.data.meta_insights_time_1 != null && !isValidHhMm(parsed.data.meta_insights_time_1)) {
    return apiError(400, "INVALID_BODY", "meta_insights_time_1 must be HH:MM.");
  }
  if (parsed.data.meta_insights_time_2 != null && !isValidHhMm(parsed.data.meta_insights_time_2)) {
    return apiError(400, "INVALID_BODY", "meta_insights_time_2 must be HH:MM.");
  }

  const supabase = createClient();
  const { data, error } = await supabase
    .from("automation_clock_settings")
    .update({ ...parsed.data, updated_by: check.auth.profile.id })
    .eq("id", true)
    .select("*")
    .maybeSingle<Partial<AutomationClockSettings>>();
  if (error) {
    if (error.code === RELATION_DOES_NOT_EXIST) {
      return apiError(409, "MIGRATION_REQUIRED", "Apply automation_schedule_control migration first.");
    }
    // Missing sync columns until 20260802070000 / always-live migration is applied.
    if (
      error.message?.includes("courier_poll_minutes") ||
      error.message?.includes("inbox_sync_mode") ||
      error.message?.includes("courier_sync_mode") ||
      error.message?.includes("shopify_sync_mode") ||
      error.message?.includes("meta_insights_time") ||
      error.code === "42703"
    ) {
      return apiError(
        409,
        "MIGRATION_REQUIRED",
        "Apply automation clock sync + always-live migrations first.",
      );
    }
    return apiError(500, "DB_ERROR", error.message);
  }
  if (!data) return apiError(404, "NOT_FOUND", "Clock settings not found.");

  try {
    const queue = getAutomationsQueue();
    await queue.add(
      "automation-clock-reload",
      { kind: "automation-clock-reload" },
      { ...AUTOMATION_JOB_OPTIONS, jobId: `automation-clock-reload|${Date.now()}` },
    );
  } catch {
    // Worker will pick up new intervals on next boot even if enqueue fails.
  }

  return NextResponse.json({ settings: mergeClockSettings(data) });
}
