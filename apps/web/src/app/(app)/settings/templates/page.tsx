import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { TemplatesTable, type WaTemplateRow } from "./templates-table";

export const metadata = { title: "Templates" };
export const dynamic = "force-dynamic";

/**
 * WhatsApp message template manager (spec 6.9) — mirrors the templates
 * approved on the connected WABA so agents can pick them from the inbox
 * outside the 24h customer-care window.
 */
export default async function TemplatesPage() {
  const auth = await getCurrentProfile();
  // (app)/layout.tsx already redirected anonymous visitors.
  if (!auth) return null;

  const canEdit = can(auth.profile.role, "automations.edit");

  const supabase = createClient();
  const { data: templates, error } = await supabase
    .from("wa_templates")
    .select("id, name, language, category, body, variables, meta_template_id, status, updated_at")
    .order("name", { ascending: true })
    .returns<WaTemplateRow[]>();

  if (error) {
    throw new Error(`Failed to load templates: ${error.message}`);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="WhatsApp templates"
        description="Pre-approved message templates from your connected WhatsApp Business Account. Sync to pull the latest approval statuses from Meta."
      />
      {!canEdit && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Read-only</CardTitle>
            <CardDescription>
              Only owners and managers can sync templates from WhatsApp.
            </CardDescription>
          </CardHeader>
        </Card>
      )}
      <TemplatesTable templates={templates ?? []} canEdit={canEdit} />
    </div>
  );
}
