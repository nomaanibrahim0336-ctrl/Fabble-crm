/**
 * Meta (Facebook) Marketing API client and OAuth helpers (spec 5.2).
 *
 * Used by the OAuth callback (apps/web) to exchange codes/tokens and list ad
 * accounts, and by the worker's `meta_ads` sync jobs to pull campaigns +
 * insights and to push campaign status/budget changes.
 */

import { fetchWithTimeout } from "./http";

export const META_GRAPH_API_VERSION = "v21.0";

const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_API_VERSION}`;

/**
 * Scopes requested during Facebook Login OAuth (spec 5.2). Limited to what
 * `MetaAdsClient` actually calls — ad account listing, campaign read/write,
 * and ads insights. Page/Messenger scopes (`pages_show_list`,
 * `pages_manage_metadata`, `pages_messaging`, `read_insights`) are unused by
 * this integration (those belong to the separate WhatsApp/Messenger app) and
 * Facebook rejects them as invalid unless the app has the matching products
 * configured.
 */
export const META_OAUTH_SCOPES = [
  "ads_read",
  "ads_management",
  "business_management",
] as const;

export interface MetaTokenResult {
  accessToken: string;
  /** Seconds until expiry, when returned by the API (long-lived tokens: ~60 days). */
  expiresInSeconds: number | null;
}

interface MetaGraphErrorBody {
  error?: { message?: string; type?: string; code?: number };
}

async function metaGraphFetch<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(`${META_GRAPH_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = await fetchWithTimeout("Meta", url.toString());
  const json = (await response.json().catch(() => null)) as (T & MetaGraphErrorBody) | null;
  if (!response.ok || json === null || json.error) {
    throw new Error(json?.error?.message ?? `Meta Graph API request to ${path} failed (${response.status}).`);
  }
  return json;
}

/** Step 2 of spec 5.2: exchanges the OAuth `code` for a short-lived user access token. */
export async function exchangeMetaCode(
  code: string,
  redirectUri: string,
  appId: string,
  appSecret: string,
): Promise<MetaTokenResult> {
  const json = await metaGraphFetch<{ access_token: string; expires_in?: number }>("/oauth/access_token", {
    client_id: appId,
    client_secret: appSecret,
    redirect_uri: redirectUri,
    code,
  });
  return { accessToken: json.access_token, expiresInSeconds: json.expires_in ?? null };
}

/** Exchanges a (short- or long-lived) user token for a fresh ~60-day long-lived token (spec 5.2 steps 2 & 4). */
export async function exchangeMetaLongLivedToken(
  token: string,
  appId: string,
  appSecret: string,
): Promise<MetaTokenResult> {
  const json = await metaGraphFetch<{ access_token: string; expires_in?: number }>("/oauth/access_token", {
    grant_type: "fb_exchange_token",
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: token,
  });
  return { accessToken: json.access_token, expiresInSeconds: json.expires_in ?? null };
}

export interface MetaAdAccount {
  id: string; // "act_123..."
  name: string;
  currency: string;
}

export interface MetaCampaign {
  id: string;
  name: string;
  objective: string | null;
  status: string;
  daily_budget?: string;
}

export interface MetaInsightAction {
  action_type: string;
  value: string;
}

export interface MetaInsightRow {
  date_start: string;
  campaign_id: string;
  spend: string;
  impressions: string;
  clicks: string;
  ctr: string;
  cpm: string;
  actions?: MetaInsightAction[];
  action_values?: MetaInsightAction[];
}

/** Sums `value` for matching `action_type`s out of an insights row's `actions`/`action_values` array. */
export function sumMetaInsightAction(actions: MetaInsightAction[] | undefined, actionTypes: string[]): number {
  if (!actions) return 0;
  let total = 0;
  for (const action of actions) {
    if (actionTypes.includes(action.action_type)) {
      total += Number(action.value) || 0;
    }
  }
  return total;
}

/** Action types counted as "purchases" for Meta-reported ROAS (spec 5.2). */
export const META_PURCHASE_ACTION_TYPES = ["purchase", "omni_purchase"];

/** Action type counted as a "messaging conversation" for DM campaigns (spec 5.2). */
export const META_MESSAGING_CONVERSATION_ACTION_TYPES = [
  "onsite_conversion.messaging_conversation_started_7d",
];

/** Minimal Meta Marketing API client (spec 5.2). All calls are bearer-authenticated with a user access token. */
export class MetaAdsClient {
  constructor(private readonly accessToken: string) {}

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    return metaGraphFetch<T>(path, { ...params, access_token: this.accessToken });
  }

  private async post(path: string, params: Record<string, string>): Promise<void> {
    const url = `${META_GRAPH_BASE_URL}${path}`;
    const body = new URLSearchParams({ ...params, access_token: this.accessToken });
    const response = await fetchWithTimeout("Meta", url, { method: "POST", body });
    const json = (await response.json().catch(() => null)) as MetaGraphErrorBody | null;
    if (!response.ok || json?.error) {
      throw new Error(json?.error?.message ?? `Meta Graph API request to ${path} failed (${response.status}).`);
    }
  }

  /** `GET /me/adaccounts` — ad accounts the user can manage (spec 5.2 step 3). */
  async getAdAccounts(): Promise<MetaAdAccount[]> {
    const json = await this.get<{ data: MetaAdAccount[] }>("/me/adaccounts", {
      fields: "id,name,currency",
    });
    return json.data;
  }

  /** `GET /act_{id}/campaigns?fields=name,objective,status,daily_budget` (spec 5.2). */
  async getCampaigns(adAccountId: string): Promise<MetaCampaign[]> {
    const json = await this.get<{ data: MetaCampaign[] }>(`/${adAccountId}/campaigns`, {
      fields: "name,objective,status,daily_budget",
      limit: "200",
    });
    return json.data;
  }

  /**
   * `GET /act_{id}/insights?level=campaign&time_increment=1&date_preset=last_30d`
   * (spec 5.2) — one row per campaign per day.
   */
  async getCampaignInsights(adAccountId: string, datePreset: string = "last_30d"): Promise<MetaInsightRow[]> {
    const json = await this.get<{ data: MetaInsightRow[] }>(`/${adAccountId}/insights`, {
      level: "campaign",
      time_increment: "1",
      date_preset: datePreset,
      fields: "campaign_id,spend,impressions,clicks,ctr,cpm,actions,action_values",
    });
    return json.data;
  }

  /** `POST /{campaign_id}` with `status=ACTIVE|PAUSED` (spec 5.2 outbound controls). */
  async setCampaignStatus(campaignId: string, status: "ACTIVE" | "PAUSED"): Promise<void> {
    await this.post(`/${campaignId}`, { status });
  }

  /** `POST /{campaign_id}` with `daily_budget` (minor currency units, spec 5.2). */
  async setCampaignBudget(campaignId: string, dailyBudgetMinorUnits: number): Promise<void> {
    await this.post(`/${campaignId}`, { daily_budget: String(Math.round(dailyBudgetMinorUnits)) });
  }
}
