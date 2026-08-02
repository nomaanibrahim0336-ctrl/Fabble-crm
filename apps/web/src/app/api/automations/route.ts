import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_SCHEDULE_MODES,
  AUTOMATION_TRIGGERS,
  sanitizeAutomationAction,
  validateAutomationActions,
  validateAutomationSchedule,
  type AutomationAction,
  type AutomationScheduleMode,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { AUTOMATION_RULE_SELECT } from "@/lib/automation-rules";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const actionSchema = z.object({
  type: z.enum(AUTOMATION_ACTION_TYPES),
  template: z.string().optional(),
  flow_ns: z.string().optional(),
  tag: z.string().optional(),
  status: z.string().optional(),
  message: z.string().optional(),
  minutes: z.number().finite().optional(),
});

const createRuleSchema = z.object({
  name: z.string().min(1),
  trigger: z.enum(AUTOMATION_TRIGGERS),
  conditions: z.record(z.string(), z.unknown()).nullable().optional(),
  actions: z.array(actionSchema).min(1),
  is_active: z.boolean().optional(),
  schedule_mode: z.enum(AUTOMATION_SCHEDULE_MODES).optional(),
  schedule_time: z.string().nullable().optional(),
  timezone: z.string().optional(),
  quiet_hours_start: z.string().nullable().optional(),
  quiet_hours_end: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
});

function prepareActions(actions: AutomationAction[]): { ok: true; actions: AutomationAction[] } | { ok: false; error: string } {
  const cleaned = actions.map((action) => sanitizeAutomationAction(action));
  const error = validateAutomationActions(cleaned);
  if (error) return { ok: false, error };
  return { ok: true, actions: cleaned };
}

/**
 * GET /api/automations (spec 6.8) — lists automation rules ordered by name.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: rules, error } = await supabase
    .from("automation_rules")
    .select(AUTOMATION_RULE_SELECT)
    .order("created_at", { ascending: true })
    .limit(500);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ rules: rules ?? [] });
}

/**
 * POST /api/automations (spec 6.8) — creates a new automation rule.
 */
export async function POST(request: Request) {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  const body = await request.json().catch(() => null);
  const parsed = createRuleSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid request body.");
  }
  const {
    name,
    trigger,
    conditions,
    actions,
    is_active,
    schedule_mode = "event",
    schedule_time = null,
    timezone = "Asia/Karachi",
    quiet_hours_start = null,
    quiet_hours_end = null,
    description = null,
  } = parsed.data;

  const scheduleError = validateAutomationSchedule({
    schedule_mode: schedule_mode as AutomationScheduleMode,
    schedule_time,
    timezone,
    quiet_hours_start,
    quiet_hours_end,
  });
  if (scheduleError) return apiError(400, "INVALID_BODY", scheduleError);

  const prepared = prepareActions(actions);
  if (!prepared.ok) return apiError(400, "INVALID_BODY", prepared.error);

  const supabase = createClient();
  const { data: rule, error } = await supabase
    .from("automation_rules")
    .insert({
      name: name.trim(),
      trigger,
      conditions: conditions ?? null,
      actions: prepared.actions,
      is_active: is_active ?? true,
      schedule_mode,
      schedule_time: schedule_mode === "event" ? schedule_time : schedule_time,
      timezone: timezone.trim(),
      quiet_hours_start: quiet_hours_start?.trim() || null,
      quiet_hours_end: quiet_hours_end?.trim() || null,
      description: description?.trim() || null,
    })
    .select(AUTOMATION_RULE_SELECT)
    .single();
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ rule }, { status: 201 });
}
