import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AUTOMATION_CLOCK_INTERVAL_MINUTES,
  AUTOMATION_JOB_OPTIONS,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  isValidHhMm,
  type AutomationClockSettings,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getAutomationsQueue } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const RELATION_DOES_NOT_EXIST = "42P01";

const interval = z.number().int().refine(
  (n) => (AUTOMATION_CLOCK_INTERVAL_MINUTES as readonly number[]).includes(n),
  { message: "Interval must be one of 5, 10, 15, 30, 60." },
);

const patchSchema = z.object({
  no_confirmation_scan_minutes: interval.optional(),
  abandoned_cart_scan_minutes: interval.optional(),
  fulfillment_sweep_minutes: interval.optional(),
  stranded_webhook_sweep_minutes: interval.optional(),
  daily_summary_time: z.string().optional(),
  daily_summary_timezone: z.string().min(1).optional(),
  schedule_tick_enabled: z.boolean().optional(),
});

/**
 * GET /api/settings/automation-clock — singleton scanner intervals.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data, error } = await supabase
    .from("automation_clock_settings")
    .select("*")
    .eq("id", true)
    .maybeSingle<AutomationClockSettings>();
  if (error) {
    if (error.code === RELATION_DOES_NOT_EXIST) {
      return NextResponse.json({
        settings: { id: true, ...DEFAULT_AUTOMATION_CLOCK_SETTINGS },
        migration_required: true,
      });
    }
    return apiError(500, "DB_ERROR", error.message);
  }
  if (!data) {
    return NextResponse.json({
      settings: { id: true, ...DEFAULT_AUTOMATION_CLOCK_SETTINGS },
      migration_required: true,
    });
  }
  return NextResponse.json({ settings: data, migration_required: false });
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

  const supabase = createClient();
  const { data, error } = await supabase
    .from("automation_clock_settings")
    .update({ ...parsed.data, updated_by: check.auth.profile.id })
    .eq("id", true)
    .select("*")
    .maybeSingle<AutomationClockSettings>();
  if (error) {
    if (error.code === RELATION_DOES_NOT_EXIST) {
      return apiError(409, "MIGRATION_REQUIRED", "Apply automation_schedule_control migration first.");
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

  return NextResponse.json({ settings: data });
}
