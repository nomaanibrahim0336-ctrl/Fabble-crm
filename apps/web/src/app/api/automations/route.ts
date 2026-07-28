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
    .select("id, name, trigger, conditions, actions, is_active, run_count, created_at, updated_at")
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
  const { name, trigger, conditions, actions, is_active } = parsed.data;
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
    })
    .select("id, name, trigger, conditions, actions, is_active, run_count, created_at, updated_at")
    .single();
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ rule }, { status: 201 });
}
