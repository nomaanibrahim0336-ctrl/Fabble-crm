import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isFulfillmentStageEnabled,
  type FulfillmentAutomationSettings,
  type FulfillmentStage,
} from "@fabble/shared";

/**
 * Loads the singleton `fulfillment_automation_settings` row. The migration
 * seeds it with `id = true` on creation, so a missing row only happens if
 * that seed was somehow deleted — falls back to an all-off settings object
 * rather than throwing, so a corrupted config can't crash the worker.
 */
export async function loadFulfillmentSettings(supabase: SupabaseClient): Promise<FulfillmentAutomationSettings> {
  const { data, error } = await supabase
    .from("fulfillment_automation_settings")
    .select("*")
    .eq("id", true)
    .maybeSingle<FulfillmentAutomationSettings>();
  if (error) throw new Error(error.message);
  if (data) return data;

  return {
    id: true,
    enabled: false,
    stage_verification_enabled: true,
    stage_packing_enabled: true,
    stage_courier_booking_enabled: true,
    stage_dispatch_enabled: true,
    stage_delivery_tracking_enabled: true,
    stage_failed_delivery_enabled: true,
    reminders_enabled: true,
    default_courier: "leopards",
    default_weight_grams: 500,
    default_pieces: 1,
    template_verification: null,
    template_verification_reconsideration: null,
    template_packing_auth: null,
    template_packing_reconsideration: null,
    template_dispatch: null,
    template_out_for_delivery: null,
    template_delivered: null,
    template_failed_delivery: null,
    template_failed_delivery_reconsideration: null,
    template_not_interested: null,
    updated_at: new Date(0).toISOString(),
    updated_by: null,
  };
}

export function stageEnabled(settings: FulfillmentAutomationSettings, stage: FulfillmentStage): boolean {
  return isFulfillmentStageEnabled(settings, stage);
}
