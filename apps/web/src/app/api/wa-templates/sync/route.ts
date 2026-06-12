import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedWhatsAppClient } from "@/lib/whatsapp/client";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/wa-templates/sync (spec 6.9) — fetches the connected WhatsApp
 * Business Account's approved message templates and mirrors them into
 * `wa_templates`, matched by `meta_template_id` (no unique constraint, so
 * this is an explicit find-then-update/insert).
 */
export async function POST() {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  const admin = createAdminClient();
  const client = await getConnectedWhatsAppClient(admin);
  if (!client) {
    return apiError(400, "NOT_CONNECTED", "WhatsApp isn't connected.");
  }

  let templates;
  try {
    templates = await client.listTemplates();
  } catch (error) {
    return apiError(502, "WHATSAPP_ERROR", error instanceof Error ? error.message : "Failed to fetch templates.");
  }

  let synced = 0;
  for (const template of templates) {
    const { data: existing, error: selectError } = await admin
      .from("wa_templates")
      .select("id")
      .eq("meta_template_id", template.id)
      .maybeSingle<{ id: string }>();
    if (selectError) return apiError(500, "DB_ERROR", selectError.message);

    const values = {
      name: template.name,
      language: template.language,
      category: template.category,
      body: template.body,
      variables: template.variables,
      meta_template_id: template.id,
      status: template.status,
    };

    if (existing) {
      const { error } = await admin.from("wa_templates").update(values).eq("id", existing.id);
      if (error) return apiError(500, "DB_ERROR", error.message);
    } else {
      const { error } = await admin.from("wa_templates").insert(values);
      if (error) return apiError(500, "DB_ERROR", error.message);
    }
    synced += 1;
  }

  return NextResponse.json({ ok: true, synced, templates });
}
