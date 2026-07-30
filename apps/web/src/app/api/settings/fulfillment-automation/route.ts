import { NextResponse } from "next/server";
import { z } from "zod";
import type { FulfillmentAutomationSettings } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Postgres "relation does not exist" — the migration for this feature has not been applied to the target database yet. */
const RELATION_DOES_NOT_EXIST = "42P01";

/**
 * GET /api/settings/fulfillment-automation — current config for the Order
 * Fulfillment Automation admin page: the master switch, one on/off toggle
 * per stage, the standalone reminders toggle, the auto-booking defaults, and
 * which `wa_templates` name is wired to each step. Readable by any active
 * user (mirrors `fulfillment_automation_settings_select_active`); only
 * owner/manager can change it via PATCH below.
 *
 * Returns a structured `migration_required: true` response when the table
 * itself does not exist yet, so the admin UI can render a helpful message
 * instead of hanging on "Loading..." forever.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data, error } = await supabase
    .from("fulfillment_automation_settings")
    .select("*")
    .eq("id", true)
    .maybeSingle<FulfillmentAutomationSettings>();
  if (error) {
    if (error.code === RELATION_DOES_NOT_EXIST) {
      return NextResponse.json({ settings: null, migration_required: true }, { status: 200 });
    }
    return apiError(500, "DB_ERROR", error.message);
  }
  if (!data) {
    // Table exists but singleton row was never seeded. This should not happen
    // in normal operation (the migration seeds it), but a re-created database
    // could reach this state. Return the same shape as `migration_required`.
    return NextResponse.json({ settings: null, migration_required: true }, { status: 200 });
  }

  return NextResponse.json({ settings: data, migration_required: false });
}

const bodySchema = z.object({
  enabled: z.boolean().optional(),
  stage_verification_enabled: z.boolean().optional(),
  stage_packing_enabled: z.boolean().optional(),
  stage_courier_booking_enabled: z.boolean().optional(),
  stage_dispatch_enabled: z.boolean().optional(),
  stage_delivery_tracking_enabled: z.boolean().optional(),
  stage_failed_delivery_enabled: z.boolean().optional(),
  reminders_enabled: z.boolean().optional(),
  default_courier: z.enum(["leopards", "postex", "tcs", "trax"]).optional(),
  default_weight_grams: z.number().int().min(1).max(50_000).optional(),
  default_pieces: z.number().int().min(1).max(50).optional(),
  template_verification: z.string().trim().max(255).nullable().optional(),
  template_verification_reconsideration: z.string().trim().max(255).nullable().optional(),
  template_packing_auth: z.string().trim().max(255).nullable().optional(),
  template_packing_reconsideration: z.string().trim().max(255).nullable().optional(),
  template_dispatch: z.string().trim().max(255).nullable().optional(),
  template_out_for_delivery: z.string().trim().max(255).nullable().optional(),
  template_delivered: z.string().trim().max(255).nullable().optional(),
  template_failed_delivery: z.string().trim().max(255).nullable().optional(),
  template_failed_delivery_reconsideration: z.string().trim().max(255).nullable().optional(),
  template_not_interested: z.string().trim().max(255).nullable().optional(),
});

/**
 * PATCH /api/settings/fulfillment-automation — owner/manager-only (spec:
 * same gate as the generic automations engine's "Automations edit"
 * capability, since this workflow is itself an automation). Partial update:
 * only the fields present in the body are changed, so the master switch and
 * each per-stage toggle can each be flipped independently from the admin UI.
 */
export async function PATCH(request: Request) {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((issue) => issue.message).join(" "));
  }
  if (Object.keys(parsed.data).length === 0) {
    return apiError(400, "VALIDATION_ERROR", "No fields to update.");
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("fulfillment_automation_settings")
    .update({ ...parsed.data, updated_by: check.auth.profile.id })
    .eq("id", true)
    .select("*")
    .maybeSingle<FulfillmentAutomationSettings>();
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ settings: data });
}
