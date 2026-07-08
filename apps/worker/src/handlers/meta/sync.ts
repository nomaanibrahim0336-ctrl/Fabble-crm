import type { SupabaseClient } from "@supabase/supabase-js";
import {
  exchangeMetaLongLivedToken,
  MetaAdsClient,
  META_MESSAGING_CONVERSATION_ACTION_TYPES,
  META_PURCHASE_ACTION_TYPES,
  sumMetaInsightAction,
} from "@fabble/shared";

import { errMsg, getConnectedMetaAdsCredentials, log, saveMetaAdsToken } from "./util";

/** Meta returns campaign `daily_budget` in minor currency units (spec 5.2). */
const MINOR_UNITS_PER_MAJOR = 100;

interface AdAccountRow {
  id: string;
  meta_ad_account_id: string;
}

interface CampaignRow {
  id: string;
  meta_campaign_id: string;
}

/**
 * Runs a Meta Ads `insights-sync` job (spec 5.2): for every ad account
 * linked to this integration, pulls campaigns and the last 30 days of daily
 * campaign-level insights, and upserts `campaigns` / `ad_insights_daily`.
 */
export async function runMetaInsightsSync(supabase: SupabaseClient, integrationId: string): Promise<void> {
  const { accessToken } = await getConnectedMetaAdsCredentials(supabase, integrationId);
  const client = new MetaAdsClient(accessToken);

  const { data: adAccounts, error: adAccountsError } = await supabase
    .from("ad_accounts")
    .select("id, meta_ad_account_id")
    .eq("integration_id", integrationId)
    .returns<AdAccountRow[]>();
  if (adAccountsError) {
    throw new Error(`load ad_accounts failed: ${adAccountsError.message}`);
  }

  let campaignsUpserted = 0;
  let insightsUpserted = 0;

  for (const adAccount of adAccounts ?? []) {
    if (!adAccount.meta_ad_account_id) continue;

    try {
      const campaigns = await client.getCampaigns(adAccount.meta_ad_account_id);
      if (campaigns.length > 0) {
        const { error } = await supabase.from("campaigns").upsert(
          campaigns.map((campaign) => ({
            ad_account_id: adAccount.id,
            meta_campaign_id: campaign.id,
            name: campaign.name,
            objective: campaign.objective,
            status: campaign.status,
            daily_budget: campaign.daily_budget
              ? Number(campaign.daily_budget) / MINOR_UNITS_PER_MAJOR
              : null,
          })),
          { onConflict: "meta_campaign_id" },
        );
        if (error) throw new Error(`upsert campaigns failed: ${error.message}`);
        campaignsUpserted += campaigns.length;
      }

      const { data: campaignRows, error: campaignRowsError } = await supabase
        .from("campaigns")
        .select("id, meta_campaign_id")
        .eq("ad_account_id", adAccount.id)
        .returns<CampaignRow[]>();
      if (campaignRowsError) {
        throw new Error(`load campaigns failed: ${campaignRowsError.message}`);
      }
      const campaignIdByMetaId = new Map((campaignRows ?? []).map((row) => [row.meta_campaign_id, row.id]));

      const insights = await client.getCampaignInsights(adAccount.meta_ad_account_id, "last_30d");
      if (insights.length > 0) {
        const { error } = await supabase.from("ad_insights_daily").upsert(
          insights.map((row) => ({
            date: row.date_start,
            level: "campaign" as const,
            meta_object_id: row.campaign_id,
            campaign_id: campaignIdByMetaId.get(row.campaign_id) ?? null,
            spend: Number(row.spend) || 0,
            impressions: Number(row.impressions) || 0,
            clicks: Number(row.clicks) || 0,
            ctr: Number(row.ctr) || 0,
            cpm: Number(row.cpm) || 0,
            purchases: sumMetaInsightAction(row.actions, META_PURCHASE_ACTION_TYPES),
            purchase_value: sumMetaInsightAction(row.action_values, META_PURCHASE_ACTION_TYPES),
            messaging_conversations: sumMetaInsightAction(row.actions, META_MESSAGING_CONVERSATION_ACTION_TYPES),
          })),
          { onConflict: "date,level,meta_object_id" },
        );
        if (error) throw new Error(`upsert ad_insights_daily failed: ${error.message}`);
        insightsUpserted += insights.length;
      }
    } catch (error) {
      log("error", "insights sync failed for ad account", {
        integrationId,
        adAccountId: adAccount.meta_ad_account_id,
        error: errMsg(error),
      });
      await supabase
        .from("integrations")
        .update({ last_error: errMsg(error).slice(0, 1000) })
        .eq("id", integrationId);
      throw error;
    }
  }

  await supabase
    .from("integrations")
    .update({ last_sync_at: new Date().toISOString(), last_error: null })
    .eq("id", integrationId);

  log("info", "insights sync complete", {
    integrationId,
    adAccounts: adAccounts?.length ?? 0,
    campaignsUpserted,
    insightsUpserted,
  });
}

/** Refresh window (spec 5.2): re-exchange tokens once fewer than this many days remain. */
const TOKEN_REFRESH_WINDOW_DAYS = 15;

/**
 * Runs a Meta Ads `token-refresh` job (spec 5.2): re-exchanges the
 * long-lived access token for a fresh ~60-day token when it is within
 * {@link TOKEN_REFRESH_WINDOW_DAYS} of expiring.
 */
export async function runMetaTokenRefresh(supabase: SupabaseClient, integrationId: string): Promise<void> {
  const { accessToken, tokenExpiresAt } = await getConnectedMetaAdsCredentials(supabase, integrationId);

  if (tokenExpiresAt) {
    const msRemaining = new Date(tokenExpiresAt).getTime() - Date.now();
    const daysRemaining = msRemaining / (24 * 60 * 60 * 1000);
    if (daysRemaining > TOKEN_REFRESH_WINDOW_DAYS) {
      log("info", "token refresh skipped, not yet due", { integrationId, daysRemaining });
      return;
    }
  }

  // Meta Ads tokens are issued by the Meta Ads app (META_ADS_APP_ID / _SECRET),
  // so the long-lived-token refresh must use those same credentials — Meta
  // rejects an fb_exchange_token refresh when the app_id/secret don't own the
  // token. Fall back to the legacy META_APP_* vars for older single-app setups.
  const appId = process.env.META_ADS_APP_ID ?? process.env.META_APP_ID;
  const appSecret = process.env.META_ADS_APP_SECRET ?? process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("META_ADS_APP_ID / META_ADS_APP_SECRET not configured");
  }

  try {
    const refreshed = await exchangeMetaLongLivedToken(accessToken, appId, appSecret);
    const tokenExpiresAtNew =
      refreshed.expiresInSeconds != null
        ? new Date(Date.now() + refreshed.expiresInSeconds * 1000).toISOString()
        : null;
    await saveMetaAdsToken(supabase, integrationId, refreshed.accessToken, tokenExpiresAtNew);
    log("info", "token refresh succeeded", { integrationId });
  } catch (error) {
    log("error", "token refresh failed", { integrationId, error: errMsg(error) });
    await supabase
      .from("integrations")
      .update({ last_error: `Token refresh failed: ${errMsg(error)}`.slice(0, 1000) })
      .eq("id", integrationId);
    throw error;
  }
}
