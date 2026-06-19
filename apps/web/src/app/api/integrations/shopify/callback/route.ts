import { NextResponse, type NextRequest } from "next/server";
import {
  can,
  encryptCredentials,
  getEncryptionKeyFromEnv,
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
import { getSyncJobsQueue } from "@/lib/queue";
import { ShopifyAdminClient } from "@/lib/shopify/client";
import {
  debugVerifyStateCookie,
  exchangeCodeForToken,
  getShopifyEnv,
  normalizeShopDomain,
  SHOPIFY_STATE_COOKIE,
  verifyOAuthHmac,
  verifyStateCookie,
  type ShopifyEnv,
} from "@/lib/shopify/oauth";
import { registerShopifyWebhooks } from "@/lib/shopify/register-webhooks";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/integrations/shopify/callback (spec 5.1 steps 3–4, 8, 9.2).
 *
 * Shopify redirects the owner's browser here after consent. We:
 *   1. verify the signed `state` cookie (nonce + shop + expiry — CSRF guard)
 *   2. verify the `hmac` query param (HMAC-SHA256 of the sorted query string
 *      minus `hmac`, keyed with SHOPIFY_API_SECRET)
 *   3. exchange `code` for a permanent access token
 *   4. AES-256-GCM-encrypt the token and upsert the `integrations` row
 *   5. register the spec 5.1 webhooks (failures recorded in `last_error`,
 *      never fatal — the receiver route itself ships in step 5B)
 *
 * The user is then redirected back to /settings/integrations with
 * `?shopify=connected` or `?shopify_error=<message>`.
 */
export async function GET(request: NextRequest) {
  let env: ShopifyEnv;
  try {
    env = getShopifyEnv();
  } catch (error) {
    // Without APP_URL we can still redirect relative to the request origin.
    return redirectBack(
      request.nextUrl.origin,
      error instanceof Error ? error.message : "Shopify env vars missing.",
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
  const shopDomain = normalizeShopDomain(params.get("shop") ?? "");

  if (!code || !state || !shopDomain) {
    return redirectBack(
      env.appUrl,
      "Shopify returned an incomplete callback (missing code/state/shop).",
    );
  }

  // (1) CSRF: state nonce must match the signed httpOnly cookie we set when
  // the flow started, for this exact shop, within the 10-minute TTL.
  const stateCookie = request.cookies.get(SHOPIFY_STATE_COOKIE)?.value;
  if (!verifyStateCookie(stateCookie, state, shopDomain, env.apiSecret)) {
    // TEMP DIAGNOSTIC: surface the exact failing check + host info directly in
    // the error so we can root-cause without relying on the log viewer.
    const reason = debugVerifyStateCookie(
      stateCookie,
      state,
      shopDomain,
      env.apiSecret,
    );
    const appHost = (() => {
      try {
        return new URL(env.appUrl).host;
      } catch {
        return env.appUrl;
      }
    })();
    const reqHost = request.headers.get("host") ?? request.nextUrl.host;
    const cookieNames = request.cookies.getAll().map((c) => c.name).join("|") || "none";
    return redirectBack(
      env.appUrl,
      `OAuth state check failed [reason=${reason}] [appHost=${appHost}] [reqHost=${reqHost}] [cookies=${cookieNames}] — please start the Shopify connect again.`,
    );
  }

  // (2) Authenticity: the query string must carry a valid Shopify HMAC.
  if (!verifyOAuthHmac(params, env.apiSecret)) {
    console.error("shopify callback: invalid hmac for shop", shopDomain);
    return redirectBack(env.appUrl, "Shopify HMAC verification failed.");
  }

  // (3) Code → permanent access token.
  let accessToken: string;
  let scope: string[];
  try {
    ({ accessToken, scope } = await exchangeCodeForToken(shopDomain, code, env));
  } catch (error) {
    console.error("shopify callback: token exchange failed:", error);
    return redirectBack(
      env.appUrl,
      "Shopify token exchange failed — please try connecting again.",
    );
  }

  // (4) Encrypt + upsert into the credential vault (spec 9.1).
  let encryptionKey: Buffer;
  try {
    encryptionKey = getEncryptionKeyFromEnv();
  } catch (error) {
    return redirectBack(
      env.appUrl,
      error instanceof Error ? error.message : "Encryption key unavailable.",
    );
  }
  const envelope = encryptCredentials(
    { access_token: accessToken, shop_domain: shopDomain },
    encryptionKey,
  );

  const supabase = createClient();
  const values = {
    provider: "shopify" as const,
    display_name: "Shopify",
    status: "connected",
    auth_type: "oauth2" as const,
    credentials_encrypted: toByteaLiteral(envelope),
    scopes: scope,
    external_account_id: shopDomain,
    token_expires_at: null, // Shopify offline tokens do not expire
    last_error: null,
    connected_by: auth.profile.id,
  };

  let integrationId: string;
  let before: Record<string, unknown> | null = null;
  try {
    const existing = await findIntegrationRow(supabase, "shopify");
    if (existing) {
      before = {
        provider: "shopify",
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
    console.error("shopify callback: integration upsert failed:", error);
    return redirectBack(env.appUrl, "Failed to store the Shopify connection.");
  }

  // (5) Register webhooks (spec 5.1 table). Best-effort: a fake dev store or
  // an unreachable APP_URL must not break the connection itself.
  let webhookWarning: string | null = null;
  try {
    const client = new ShopifyAdminClient(shopDomain, accessToken);
    const result = await registerShopifyWebhooks(client, env.appUrl);
    if (result.failed.length > 0) {
      webhookWarning =
        `Webhook registration incomplete (${result.registered.length} ok, ` +
        `${result.failed.length} failed): ` +
        result.failed.map((f) => `${f.topic}: ${f.error}`).join("; ");
    }
  } catch (error) {
    webhookWarning = `Webhook registration failed: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
  if (webhookWarning) {
    console.error("shopify callback:", webhookWarning);
    await supabase
      .from("integrations")
      .update({ last_error: webhookWarning.slice(0, 1000) })
      .eq("id", integrationId);
  }

  // (6) Kick off the initial backfill (spec 5C) — products, customers, last
  // 90 days of orders, inventory. Best-effort: a queue/Redis hiccup must not
  // break the connection itself; the owner can retry via "Sync now".
  try {
    const job: SyncJob = { provider: "shopify", integrationId, mode: "backfill" };
    await getSyncJobsQueue().add(syncJobName("shopify", "backfill"), job, SYNC_JOB_OPTIONS);
  } catch (error) {
    console.error("shopify callback: failed to enqueue initial backfill:", error);
  }

  // Audit (spec 9.6) — never includes the token.
  await insertAuditLog(supabase, {
    user_id: auth.profile.id,
    action: "integration.connected",
    entity_type: "integration",
    entity_id: integrationId,
    before,
    after: {
      provider: "shopify",
      status: "connected",
      auth_type: "oauth2",
      external_account_id: shopDomain,
      scopes: scope,
      webhook_registration: webhookWarning ? "partial" : "ok",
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
    url.searchParams.set("shopify_error", errorMessage);
  } else {
    url.searchParams.set("shopify", "connected");
  }
  const response = NextResponse.redirect(url);
  response.cookies.delete(SHOPIFY_STATE_COOKIE);
  return response;
}
