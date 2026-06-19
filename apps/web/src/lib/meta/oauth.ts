import { createHmac, randomBytes, timingSafeEqual } from "crypto";

import { META_GRAPH_API_VERSION, META_OAUTH_SCOPES } from "@fabble/shared";

/**
 * Meta (Facebook) Login for Business OAuth 2.0 helpers (spec 5.2).
 *
 * Flow: POST /api/integrations/meta_ads/connect builds the authorize URL and
 * stores a signed `state` nonce in an httpOnly cookie; GET
 * /api/integrations/meta_ads/callback verifies state, exchanges the code for
 * a short-lived token, then exchanges that for a ~60-day long-lived token.
 */

/** httpOnly cookie carrying the signed OAuth state between connect and callback. */
export const META_STATE_COOKIE = "fabble_meta_oauth_state";

/** State nonce expires after 10 minutes. */
const STATE_TTL_MS = 10 * 60 * 1000;

export interface MetaEnv {
  appId: string;
  appSecret: string;
  appUrl: string;
}

/**
 * Reads Meta environment variables (spec 12) or throws.
 * For Meta Ads, reads META_ADS_APP_ID / META_ADS_APP_SECRET (preferred).
 * For WhatsApp, reads META_APP_ID / META_APP_SECRET (legacy).
 * Always reads APP_URL.
 */
export function getMetaEnv(
  env: Record<string, string | undefined> = process.env,
  provider: "meta_ads" | "whatsapp" = "whatsapp",
): MetaEnv {
  const appIdKey = provider === "meta_ads" ? "META_ADS_APP_ID" : "META_APP_ID";
  const appSecretKey = provider === "meta_ads" ? "META_ADS_APP_SECRET" : "META_APP_SECRET";

  const appId = env[appIdKey];
  const appSecret = env[appSecretKey];
  const appUrl = env.APP_URL;
  const missing = [
    !appId && appIdKey,
    !appSecret && appSecretKey,
    !appUrl && "APP_URL",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(", ")}`,
    );
  }
  return {
    appId: appId!,
    appSecret: appSecret!,
    appUrl: appUrl!.replace(/\/+$/, ""),
  };
}

/** Builds the Facebook Login dialog URL (spec 5.2 step 1). */
export function buildAuthorizeUrl(state: string, env: MetaEnv): string {
  const params = new URLSearchParams({
    client_id: env.appId,
    redirect_uri: `${env.appUrl}/api/integrations/meta_ads/callback`,
    state,
    scope: META_OAUTH_SCOPES.join(","),
    response_type: "code",
  });
  return `https://www.facebook.com/${META_GRAPH_API_VERSION}/dialog/oauth?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Signed state cookie
//
// Value format: base64url(JSON{ nonce, exp }) + "." + HMAC-SHA256 of that
// payload keyed with META_APP_SECRET. httpOnly + signed means the browser
// can neither read nor forge it — CSRF protection during OAuth.
// ---------------------------------------------------------------------------

interface StatePayload {
  nonce: string;
  /** Expiry, epoch ms. */
  exp: number;
}

function signPayload(encoded: string, secret: string): string {
  return createHmac("sha256", secret).update(encoded).digest("base64url");
}

/** Creates the nonce plus the signed cookie value that vouches for it. */
export function createStateCookie(
  secret: string,
): { nonce: string; cookieValue: string; maxAgeSeconds: number } {
  const payload: StatePayload = {
    nonce: randomBytes(16).toString("hex"),
    exp: Date.now() + STATE_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return {
    nonce: payload.nonce,
    cookieValue: `${encoded}.${signPayload(encoded, secret)}`,
    maxAgeSeconds: Math.floor(STATE_TTL_MS / 1000),
  };
}

/**
 * Verifies the state cookie against the callback's `state` query param.
 * Returns true only when the signature is valid, the nonce matches, and the
 * payload has not expired.
 */
export function verifyStateCookie(
  cookieValue: string | undefined,
  state: string,
  secret: string,
): boolean {
  if (!cookieValue || !state) return false;
  const dot = cookieValue.lastIndexOf(".");
  if (dot <= 0) return false;
  const encoded = cookieValue.slice(0, dot);
  const signature = cookieValue.slice(dot + 1);

  const expected = signPayload(encoded, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;

  let payload: StatePayload;
  try {
    payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as StatePayload;
  } catch {
    return false;
  }

  return (
    typeof payload.nonce === "string" &&
    payload.nonce === state &&
    typeof payload.exp === "number" &&
    payload.exp > Date.now()
  );
}
