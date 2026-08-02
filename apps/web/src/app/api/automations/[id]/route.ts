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

interface RouteContext {
  params: { id: string };
}

const actionSchema = z.object({
  type: z.enum(AUTOMATION_ACTION_TYPES),
  template: z.string().optional(),
  flow_ns: z.string().optional(),
  tag: z.string().optional(),
  status: z.string().optional(),
  message: z.string().optional(),
  minutes: z.number().finite().optional(),
});

const updateRuleSchema = z.object({
  name: z.string().min(1).optional(),
  trigger: z.enum(AUTOMATION_TRIGGERS).optional(),
  conditions: z.record(z.string(), z.unknown()).nullable().optional(),
  actions: z.array(actionSchema).min(1).optional(),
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
 * PATCH /api/automations/:id — updates a rule including schedule fields.
 */
export async function PATCH(request: Request, { params }: RouteContext) {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  const body = await request.json().catch(() => null);
  const parsed = updateRuleSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid request body.");
  }
  if (Object.keys(parsed.data).length === 0) {
    return apiError(400, "INVALID_BODY", "No fields provided.");
  }

  const supabase = createClient();

  // Load current for schedule validation merge
  const { data: existing, error: loadError } = await supabase
    .from("automation_rules")
    .select("schedule_mode, schedule_time, timezone, quiet_hours_start, quiet_hours_end")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!existing) return apiError(404, "NOT_FOUND", "Automation rule not found.");

  const mergedSchedule = {
    schedule_mode: (parsed.data.schedule_mode ?? existing.schedule_mode ?? "event") as AutomationScheduleMode,
    schedule_time:
      parsed.data.schedule_time !== undefined ? parsed.data.schedule_time : (existing.schedule_time as string | null),
    timezone: parsed.data.timezone ?? (existing.timezone as string) ?? "Asia/Karachi",
    quiet_hours_start:
      parsed.data.quiet_hours_start !== undefined
        ? parsed.data.quiet_hours_start
        : (existing.quiet_hours_start as string | null),
    quiet_hours_end:
      parsed.data.quiet_hours_end !== undefined
        ? parsed.data.quiet_hours_end
        : (existing.quiet_hours_end as string | null),
  };
  const scheduleError = validateAutomationSchedule(mergedSchedule);
  if (scheduleError) return apiError(400, "INVALID_BODY", scheduleError);

  const update: Record<string, unknown> = { ...parsed.data };
  if (typeof update.name === "string") update.name = update.name.trim();
  if ("conditions" in update) update.conditions = update.conditions ?? null;
  if (typeof update.timezone === "string") update.timezone = update.timezone.trim();
  if ("quiet_hours_start" in update) {
    update.quiet_hours_start = typeof update.quiet_hours_start === "string" ? update.quiet_hours_start.trim() || null : null;
  }
  if ("quiet_hours_end" in update) {
    update.quiet_hours_end = typeof update.quiet_hours_end === "string" ? update.quiet_hours_end.trim() || null : null;
  }
  if ("description" in update) {
    update.description = typeof update.description === "string" ? update.description.trim() || null : null;
  }
  if (update.actions) {
    const prepared = prepareActions(update.actions as AutomationAction[]);
    if (!prepared.ok) return apiError(400, "INVALID_BODY", prepared.error);
    update.actions = prepared.actions;
  }

  const { data: rule, error } = await supabase
    .from("automation_rules")
    .update(update)
    .eq("id", params.id)
    .select(AUTOMATION_RULE_SELECT)
    .maybeSingle();
  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!rule) return apiError(404, "NOT_FOUND", "Automation rule not found.");

  return NextResponse.json({ rule });
}

/**
 * DELETE /api/automations/:id
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { error } = await supabase.from("automation_rules").delete().eq("id", params.id);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ ok: true });
}
