import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_TRIGGERS,
  sanitizeAutomationAction,
  validateAutomationActions,
  type AutomationAction,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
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
});

function prepareActions(actions: AutomationAction[]): { ok: true; actions: AutomationAction[] } | { ok: false; error: string } {
  const cleaned = actions.map((action) => sanitizeAutomationAction(action));
  const error = validateAutomationActions(cleaned);
  if (error) return { ok: false, error };
  return { ok: true, actions: cleaned };
}

/**
 * PATCH /api/automations/:id (spec 6.8) — updates a rule, e.g. toggling
 * `is_active` or editing its conditions/actions.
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

  const update: Record<string, unknown> = { ...parsed.data };
  if (typeof update.name === "string") update.name = update.name.trim();
  if ("conditions" in update) update.conditions = update.conditions ?? null;
  if (update.actions) {
    const prepared = prepareActions(update.actions as AutomationAction[]);
    if (!prepared.ok) return apiError(400, "INVALID_BODY", prepared.error);
    update.actions = prepared.actions;
  }

  const supabase = createClient();
  const { data: rule, error } = await supabase
    .from("automation_rules")
    .update(update)
    .eq("id", params.id)
    .select("id, name, trigger, conditions, actions, is_active, run_count, created_at, updated_at")
    .maybeSingle();
  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!rule) return apiError(404, "NOT_FOUND", "Automation rule not found.");

  return NextResponse.json({ rule });
}

/**
 * DELETE /api/automations/:id (spec 6.8) — removes a rule. Past
 * `automation_runs` rows are cascade-deleted with it.
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { error } = await supabase.from("automation_rules").delete().eq("id", params.id);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ ok: true });
}
