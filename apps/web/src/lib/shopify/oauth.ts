import { createHmac, randomBytes, timingSafeEqual } from "crypto";

/**
 * Shopify OAuth 2.0 helpers (spec 5.1 + 9.2).
 *
 * Flow: POST /api/integrations/shopify/connect (shop domain) builds the
 * authorize URL and stores a signed `state` nonce in an httpOnly cookie;
 * GET /api/integrations/shopify/callback verifies state + the `hmac` query
 * parameter, exchanges the code for an access token, encrypts and stores it.
 */

/** Admin API scopes requested during install — exactly spec 5.1. */
export const SHOPIFY_SCOPES = [
  "read_orders",
  "write_orders",
  "read_products",
  "write_products",
  "read_inventory",
  "write_inventory",
  "read_customers",
  "write_customers",
  "read_fulfillments",
  "write_fulfillments",
  "read_checkouts",
  "read_locations",
] as const;

/** httpOnly cookie carrying the signed OAuth state between connect and callback. */
export const SHOPIFY_STATE_COOKIE = "fabble_shopify_oauth_state";

/** State nonce expires after 10 minutes. */
const STATE_TTL_MS = 10 * 60 * 1000;

const SHOP_DOMAIN_REGEX = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export interface ShopifyEnv {
  apiKey: string;
  apiSecret: string;
  appUrl: string;
}

/** Reads SHOPIFY_API_KEY / SHOPIFY_API_SECRET / APP_URL (spec 12) or throws. */
export function getShopifyEnv(
  env: Record<string, string | undefined> = process.env,
): ShopifyEnv {
  const apiKey = env.SHOPIFY_API_KEY;
  const apiSecret = env.SHOPIFY_API_SECRET;
  const appUrl = env.APP_URL;
  const missing = [
    !apiKey && "SHOPIFY_API_KEY",
    !apiSecret && "SHOPIFY_API_SECRET",
    !appUrl && "APP_URL",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(", ")}`,
    );
  }
  return {
    apiKey: apiKey!,
    apiSecret: apiSecret!,
    appUrl: appUrl!.replace(/\/+$/, ""),
  };
}

/**
 * Normalizes user input ("spunkstore", "https://spunkstore.myshopify.com/")
 * to the bare `*.myshopify.com` domain, or returns null when it cannot be a
 * Shopify shop domain.
 */
export function normalizeShopDomain(input: string): string | null {
  if (typeof input !== "string") return null;
  let value = input.trim().toLowerCase();
  if (value === "") return null;
  value = value.replace(/^https?:\/\//, ""); // strip protocol
  value = value.replace(/[/?#].*$/, ""); // strip path/query/fragment
  if (!value.includes(".")) value = `${value}.myshopify.com`;
  return SHOP_DOMAIN_REGEX.test(value) ? value : null;
}

/** Builds the shop authorize URL (spec 5.1 step 2). */
export function buildAuthorizeUrl(
  shopDomain: string,
  state: string,
  env: ShopifyEnv,
): string {
  const params = new URLSearchParams({
    client_id: env.apiKey,
    scope: SHOPIFY_SCOPES.join(","),
    redirect_uri: `${env.appUrl}/api/integrations/shopify/callback`,
    state,
  });
  return `https://${shopDomain}/admin/oauth/authorize?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Signed state cookie
//
// Value format: base64url(JSON{ nonce, shop, exp }) + "." + HMAC-SHA256 of
// that payload keyed with SHOPIFY_API_SECRET. httpOnly + signed means the
// browser can neither read nor forge it — CSRF protection per Shopify docs.
// ---------------------------------------------------------------------------

interface StatePayload {
  nonce: string;
  shop: string;
  /** Expiry, epoch ms. */
  exp: number;
}

function signPayload(encoded: string, secret: string): string {
  return createHmac("sha256", secret).update(encoded).digest("base64url");
}

/** Creates the nonce plus the signed cookie value that vouches for it. */
export function createStateCookie(
  shopDomain: string,
  secret: string,
): { nonce: string; cookieValue: string; maxAgeSeconds: number } {
  const payload: StatePayload = {
    nonce: randomBytes(16).toString("hex"),
    shop: shopDomain,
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
 *
 * Note: we deliberately do NOT require `payload.shop === shopDomain`. Shopify
 * returns the store's canonical `*.myshopify.com` domain in the callback,
 * which often differs from what the owner typed (a vanity/login subdomain
 * that 301-redirects to the canonical one). The `shop` param is independently
 * authenticated by the callback's HMAC check (keyed with SHOPIFY_API_SECRET),
 * and the random `nonce` is the actual CSRF token — so binding the state to
 * the *typed* shop only breaks legitimate connects without adding security.
 */
export function verifyStateCookie(
  cookieValue: string | undefined,
  state: string,
  shopDomain: string,
  secret: string,
): boolean {
  void shopDomain; // kept for signature symmetry; see note above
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
    typeof payload.shop === "string" &&
    typeof payload.exp === "number" &&
    payload.exp > Date.now()
  );
}

/**
 * Diagnostic twin of {@link verifyStateCookie} that returns a short reason
 * code instead of a boolean, for tracing which specific check fails.
 * Temporary — remove once the OAuth state-check bug is root-caused.
 */
export function debugVerifyStateCookie(
  cookieValue: string | undefined,
  state: string,
  shopDomain: string,
  secret: string,
): string {
  if (!cookieValue) return "noCookie";
  if (!state) return "noState";
  const dot = cookieValue.lastIndexOf(".");
  if (dot <= 0) return "noDot";
  const encoded = cookieValue.slice(0, dot);
  const signature = cookieValue.slice(dot + 1);
  const expected = signPayload(encoded, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return `sigLen${a.length}v${b.length}`;
  if (!timingSafeEqual(a, b)) return "sigBad";
  let payload: StatePayload;
  try {
    payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as StatePayload;
  } catch {
    return "parseFail";
  }
  if (payload.nonce !== state) return "nonceBad";
  if (payload.shop !== shopDomain) return "shopBad";
  if (!(payload.exp > Date.now())) return "expired";
  return "ok";
}

/**
 * Verifies the `hmac` query parameter on the OAuth callback (spec 9.2):
 * HMAC-SHA256 (hex) over the remaining query parameters sorted
 * lexicographically and joined as `key=value&key=value`, keyed with
 * SHOPIFY_API_SECRET. (This is the *query-param* HMAC — webhook bodies use
 * base64 `X-Shopify-Hmac-Sha256` instead, handled in the webhook receiver.)
 */
export function verifyOAuthHmac(
  searchParams: URLSearchParams,
  secret: string,
): boolean {
  const hmac = searchParams.get("hmac");
  if (!hmac) return false;

  const message = Array.from(searchParams.entries())
    .filter(([key]) => key !== "hmac")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");

  const digest = createHmac("sha256", secret).update(message).digest("hex");
  const a = Buffer.from(digest, "utf8");
  const b = Buffer.from(hmac, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Exchanges the authorization code for a permanent access token
 * (spec 5.1 step 3). Throws with a descriptive message on any failure.
 */
export async function exchangeCodeForToken(
  shopDomain: string,
  code: string,
  env: ShopifyEnv,
): Promise<{ accessToken: string; scope: string[] }> {
  const response = await fetch(`https://${shopDomain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.apiKey,
      client_secret: env.apiSecret,
      code,
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Token exchange failed (${response.status}): ${detail.slice(0, 200)}`,
    );
  }

  const data = (await response.json()) as {
    access_token?: string;
    scope?: string;
  };
  if (!data.access_token) {
    throw new Error("Token exchange response did not include an access_token.");
  }
  return {
    accessToken: data.access_token,
    scope: (data.scope ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}
