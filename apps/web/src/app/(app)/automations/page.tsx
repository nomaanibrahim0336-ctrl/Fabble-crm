import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { AutomationsList, type AutomationRuleRow } from "./automations-list";

export const metadata = { title: "Automations" };
export const dynamic = "force-dynamic";

/**
 * Automation rules manager (spec 4.9 / 6.8) — trigger -> conditions ->
 * actions rules executed by the worker's `automations` queue.
 */
export default async function AutomationsPage() {
  const auth = await getCurrentProfile();
  // (app)/layout.tsx already redirected anonymous visitors.
  if (!auth) return null;

  const canEdit = can(auth.profile.role, "automations.edit");

  const supabase = createClient();
  const { data: rules, error } = await supabase
    .from("automation_rules")
    .select(
      "id, name, trigger, conditions, actions, is_active, run_count, schedule_mode, schedule_time, timezone, quiet_hours_start, quiet_hours_end, description, created_at, updated_at",
    )
    .order("created_at", { ascending: true })
    .returns<AutomationRuleRow[]>();

  if (error) {
    throw new Error(`Failed to load automation rules: ${error.message}`);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Automations"
        description="Visual rules for confirmations, follow-ups and shipment triggers — no JSON editing."
      />
      {!canEdit && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Read-only</CardTitle>
            <CardDescription>Only owners and managers can create or edit automation rules.</CardDescription>
          </CardHeader>
        </Card>
      )}
      <AutomationsList
        rules={(rules ?? []).map((rule) => ({
          ...rule,
          schedule_mode: rule.schedule_mode ?? "event",
          schedule_time: rule.schedule_time ?? null,
          timezone: rule.timezone || "Asia/Karachi",
          quiet_hours_start: rule.quiet_hours_start ?? null,
          quiet_hours_end: rule.quiet_hours_end ?? null,
          description: rule.description ?? null,
        }))}
        canEdit={canEdit}
      />
    </div>
  );
}
