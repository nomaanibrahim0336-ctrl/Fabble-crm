import { NextResponse } from "next/server";
import { z } from "zod";

import { apiError, requireRole } from "@/lib/api-auth";
import { insertAuditLog } from "@/lib/integrations";
import { getConnectedMetaAdsClient } from "@/lib/meta/client";
import { enqueueMetaInsightsOnCampaignActivity } from "@/lib/sync-always-live";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

const bodySchema = z.object({
  status: z.enum(["ACTIVE", "PAUSED"]),
});

/**
 * POST /api/ads/campaigns/:id/status (spec 5.2 / 6.6) — pauses or resumes a
 * Meta campaign. Pushes the change to the Meta Marketing API first, then
 * mirrors the new status onto the `campaigns` row and appends an audit
 * entry. `:id` is the `campaigns.id` (uuid), not the Meta campaign id.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("ads.write");
  if (!check.ok) return check.response;

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid request body.");
  }

  const supabase = createClient();
  const { data: campaign, error: loadError } = await supabase
    .from("campaigns")
    .select("id, meta_campaign_id, name, status")
    .eq("id", params.id)
    .maybeSingle<{ id: string; meta_campaign_id: string | null; name: string | null; status: string | null }>();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!campaign) return apiError(404, "NOT_FOUND", "Campaign not found.");
  if (!campaign.meta_campaign_id) {
    return apiError(409, "NOT_SYNCED", "Campaign has not been synced from Meta yet.");
  }

  const client = await getConnectedMetaAdsClient(supabase);
  if (!client) {
    return apiError(503, "INTEGRATION_UNAVAILABLE", "Meta Ads is not connected. Connect it in Settings → Integrations.");
  }

  try {
    await client.setCampaignStatus(campaign.meta_campaign_id, parsed.data.status);
  } catch (error) {
    return apiError(502, "META_API_ERROR", error instanceof Error ? error.message : "Meta API request failed.");
  }

  const { data: updated, error: updateError } = await supabase
    .from("campaigns")
    .update({ status: parsed.data.status })
    .eq("id", campaign.id)
    .select("id, name, status, daily_budget")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  await insertAuditLog(supabase, {
    user_id: check.auth.profile.id,
    action: "campaign.status_changed",
    entity_type: "campaign",
    entity_id: campaign.id,
    before: { status: campaign.status },
    after: { status: parsed.data.status, name: campaign.name },
  });

  void enqueueMetaInsightsOnCampaignActivity();

  return NextResponse.json({ campaign: updated });
}
