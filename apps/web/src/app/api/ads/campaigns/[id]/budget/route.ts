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

/** Meta expects `daily_budget` in minor currency units (spec 5.2), e.g. paisa for PKR. */
const MINOR_UNITS_PER_MAJOR = 100;

const bodySchema = z.object({
  daily_budget: z.number().positive("Daily budget must be a positive number."),
});

/**
 * POST /api/ads/campaigns/:id/budget (spec 5.2 / 6.6) — updates a Meta
 * campaign's daily budget. `daily_budget` is in major currency units (e.g.
 * PKR); converted to minor units for the Meta API. Pushes the change to the
 * Meta Marketing API first, then mirrors it onto the `campaigns` row and
 * appends an audit entry. `:id` is the `campaigns.id` (uuid).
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
    .select("id, meta_campaign_id, name, daily_budget")
    .eq("id", params.id)
    .maybeSingle<{ id: string; meta_campaign_id: string | null; name: string | null; daily_budget: number | null }>();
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
    await client.setCampaignBudget(campaign.meta_campaign_id, parsed.data.daily_budget * MINOR_UNITS_PER_MAJOR);
  } catch (error) {
    return apiError(502, "META_API_ERROR", error instanceof Error ? error.message : "Meta API request failed.");
  }

  const { data: updated, error: updateError } = await supabase
    .from("campaigns")
    .update({ daily_budget: parsed.data.daily_budget })
    .eq("id", campaign.id)
    .select("id, name, status, daily_budget")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  await insertAuditLog(supabase, {
    user_id: check.auth.profile.id,
    action: "campaign.budget_changed",
    entity_type: "campaign",
    entity_id: campaign.id,
    before: { daily_budget: campaign.daily_budget },
    after: { daily_budget: parsed.data.daily_budget, name: campaign.name },
  });

  void enqueueMetaInsightsOnCampaignActivity();

  return NextResponse.json({ campaign: updated });
}
