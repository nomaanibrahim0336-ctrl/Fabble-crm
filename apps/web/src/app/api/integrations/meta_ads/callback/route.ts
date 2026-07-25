import { NextResponse, type NextRequest } from "next/server";
import {
  log,
  can,
  encryptCredentials,
  exchangeMetaCode,
  exchangeMetaLongLivedToken,
  getEncryptionKeyFromEnv,
  MetaAdsClient,
  syncJobName,
  SYNC_JOB_OPTIONS,
  type SyncJob,
} from "@fabble/shared";

import { getCurrentProfile } from "@/lib/auth";
import {
  findIntegrationRow,
  insertAuditLog,
  toByteaLiteral,
} from "@/lib/integrations";
import {
  getMetaEnv,
  META_STATE_COOKIE,
  verifyStateCookie,
  type MetaEnv,
} from "@/lib/meta/oauth";
import { getSyncJobsQueue } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/integrations/meta_ads/callback (spec 5.2 steps 1–4).
 *
 * Facebook redirects the owner's browser here after consent. We:
 *   1. verify the signed `state` cookie (nonce + expiry — CSRF guard)
 *   2. exchange `code` for a short-lived user access token
 *   3. exchange that for a ~60-day long-lived token
 *   4. AES-256-GCM-encrypt the token and upsert the `integrations` row
 *   5. list the user's ad accounts and upsert `ad_accounts` rows
 *   6. enqueue an initial `insights-sync` job
 *
 * The user is then redirected back to /settings/integrations with
 * `?meta_ads=connected` or `?meta_ads_error=<message>`.
 */
export async function GET(request: NextRequest) {
  let env: MetaEnv;
  try {
    env = getMetaEnv(undefined, "meta_ads");
  } catch (error) {
    return redirectBack(
      request.nextUrl.origin,
      error instanceof Error ? error.message : "Meta env vars missing.",
    );
  }

  // The callback rides the owner's own browser session (they initiated the
  // connect seconds ago), so the normal auth + RBAC stack applies.
  const auth = await getCurrentProfile();
  if (!auth) {
    return redirectBack(env.appUrl, "Your session expired — sign in and retry.");
  }
  if (!can(auth.profile.role, "integrations.manage")) {
    return redirectBack(env.appUrl, "Only the owner can connect integrations.");
  }

  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const state = params.get("state");

  if (params.get("error")) {
    return redirectBack(
      env.appUrl,
      params.get("error_description") ?? "Facebook login was cancelled.",
    );
  }
  if (!code || !state) {
    return redirectBack(
      env.appUrl,
      "Facebook returned an incomplete callback (missing code/state).",
    );
  }

  // CSRF: state nonce must match the signed httpOnly cookie we set when the
  // flow started, within the 10-minute TTL.
  const stateCookie = request.cookies.get(META_STATE_COOKIE)?.value;
  if (!verifyStateCookie(stateCookie, state, env.appSecret)) {
    return redirectBack(
      env.appUrl,
      "OAuth state check failed — please start the Meta connect again.",
    );
  }

  const redirectUri = `${env.appUrl}/api/integrations/meta_ads/callback`;

  // Code -> short-lived token -> long-lived (~60 day) token.
  let accessToken: string;
  let expiresInSeconds: number | null;
  try {
    const shortLived = await exchangeMetaCode(code, redirectUri, env.appId, env.appSecret);
    const longLived = await exchangeMetaLongLivedToken(
      shortLived.accessToken,
      env.appId,
      env.appSecret,
    );
    accessToken = longLived.accessToken;
    expiresInSeconds = longLived.expiresInSeconds;
  } catch (error) {
    log("error", "api.integrations.meta-callback", "token exchange failed", { error: error instanceof Error ? error.message : String(error) });
    return redirectBack(
      env.appUrl,
      "Meta token exchange failed — please try connecting again.",
    );
  }

  // List ad accounts the user can manage (spec 5.2 step 3).
  let adAccounts: { id: string; name: string; currency: string }[];
  try {
    adAccounts = await new MetaAdsClient(accessToken).getAdAccounts();
  } catch (error) {
    log("error", "api.integrations.meta-callback", "failed to list ad accounts", { error: error instanceof Error ? error.message : String(error) });
    return redirectBack(
      env.appUrl,
      "Connected to Meta, but could not list ad accounts — please retry.",
    );
  }

  // Encrypt + upsert into the credential vault (spec 9.1).
  let encryptionKey: Buffer;
  try {
    encryptionKey = getEncryptionKeyFromEnv();
  } catch (error) {
    return redirectBack(
      env.appUrl,
      error instanceof Error ? error.message : "Encryption key unavailable.",
    );
  }
  const envelope = encryptCredentials({ access_token: accessToken }, encryptionKey);

  const tokenExpiresAt =
    expiresInSeconds != null
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : null;

  const supabase = createClient();
  const values = {
    provider: "meta_ads" as const,
    display_name: "Meta Ads",
    status: "connected",
    auth_type: "oauth2" as const,
    credentials_encrypted: toByteaLiteral(envelope),
    external_account_id: adAccounts[0]?.id ?? null,
    token_expires_at: tokenExpiresAt,
    last_error: null,
    connected_by: auth.profile.id,
  };

  let integrationId: string;
  let before: Record<string, unknown> | null = null;
  try {
    const existing = await findIntegrationRow(supabase, "meta_ads");
    if (existing) {
      before = {
        provider: "meta_ads",
        status: existing.status,
        external_account_id: existing.external_account_id,
      };
      const { error } = await supabase
        .from("integrations")
        .update(values)
        .eq("id", existing.id);
      if (error) throw new Error(error.message);
      integrationId = existing.id;
    } else {
      const { data, error } = await supabase
        .from("integrations")
        .insert(values)
        .select("id")
        .single<{ id: string }>();
      if (error || !data) throw new Error(error?.message ?? "Insert returned no row.");
      integrationId = data.id;
    }
  } catch (error) {
    log("error", "api.integrations.meta-callback", "integration upsert failed", { error: error instanceof Error ? error.message : String(error) });
    return redirectBack(env.appUrl, "Failed to store the Meta Ads connection.");
  }

  // Upsert ad_accounts (spec 4.8) — linked to this integration.
  if (adAccounts.length > 0) {
    const { error } = await supabase.from("ad_accounts").upsert(
      adAccounts.map((account) => ({
        integration_id: integrationId,
        meta_ad_account_id: account.id,
        name: account.name,
        currency: account.currency,
      })),
      { onConflict: "meta_ad_account_id" },
    );
    if (error) {
      log("error", "api.integrations.meta-callback", "ad_accounts upsert failed", { error: error.message });
    }
  }

  // Kick off the initial insights sync (spec 5.2). Best-effort: a queue/Redis
  // hiccup must not break the connection itself; the nightly scan will retry.
  try {
    const job: SyncJob = { provider: "meta_ads", integrationId, mode: "insights-sync" };
    await getSyncJobsQueue().add(
      syncJobName("meta_ads", "insights-sync"),
      job,
      SYNC_JOB_OPTIONS,
    );
  } catch (error) {
    log("error", "api.integrations.meta-callback", "failed to enqueue initial insights sync", { error: error instanceof Error ? error.message : String(error) });
  }

  // Audit (spec 9.6) — never includes the token.
  await insertAuditLog(supabase, {
    user_id: auth.profile.id,
    action: "integration.connected",
    entity_type: "integration",
    entity_id: integrationId,
    before,
    after: {
      provider: "meta_ads",
      status: "connected",
      auth_type: "oauth2",
      ad_accounts: adAccounts.map((account) => account.id),
    },
  });

  return redirectBack(env.appUrl, null);
}

/**
 * Redirects to Settings → Integrations with a success or error query param,
 * clearing the one-shot state cookie either way.
 */
function redirectBack(baseUrl: string, errorMessage: string | null): NextResponse {
  const url = new URL("/settings/integrations", baseUrl);
  if (errorMessage) {
    url.searchParams.set("meta_ads_error", errorMessage);
  } else {
    url.searchParams.set("meta_ads", "connected");
  }
  const response = NextResponse.redirect(url);
  response.cookies.delete(META_STATE_COOKIE);
  return response;
}
