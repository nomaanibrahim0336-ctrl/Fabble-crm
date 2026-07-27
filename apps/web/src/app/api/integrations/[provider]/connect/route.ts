import { NextResponse } from "next/server";
import { z } from "zod";
import {
  encryptCredentials,
  getEncryptionKeyFromEnv,
  isProvider,
  PROVIDER_CONFIG,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { LeopardsClient, PostExClient } from "@fabble/couriers";
import {
  findIntegrationRow,
  insertAuditLog,
  toByteaLiteral,
} from "@/lib/integrations";
import { ManyChatClient } from "@/lib/manychat/client";
import { WhatsAppClient } from "@/lib/whatsapp/client";
import {
  buildAuthorizeUrl,
  createStateCookie,
  getShopifyEnv,
  normalizeShopDomain,
  SHOPIFY_STATE_COOKIE,
} from "@/lib/shopify/oauth";
import {
  buildAuthorizeUrl as buildMetaAuthorizeUrl,
  createStateCookie as createMetaStateCookie,
  getMetaEnv,
  META_STATE_COOKIE,
} from "@/lib/meta/oauth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { provider: string };
}

/**
 * POST /api/integrations/:provider/connect (spec 8) — saves api_key/token
 * credentials for a provider through the generic Connect form.
 *
 * Body: `{ credentials: { <field key>: string, ... }, external_account_id? }`
 * where the expected field keys come from `PROVIDER_CONFIG[provider].fields`
 * (packages/shared). Credentials are AES-256-GCM encrypted (spec 9.1) before
 * the upsert; the response and audit log never contain them.
 *
 * For **shopify** (oauth2) the body is `{ shop_domain }` and the response is
 * `{ redirect_url }` — the client redirects the browser to Shopify's consent
 * screen (spec 5.1); the token lands via GET /api/integrations/shopify/callback.
 * meta_ads (oauth2) still returns 501 — its flow ships in a later step.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const { provider } = params;
  if (!isProvider(provider)) {
    return apiError(404, "UNKNOWN_PROVIDER", `Unknown provider: ${provider}`);
  }

  if (provider === "shopify") {
    return startShopifyOAuth(request);
  }
  if (provider === "meta_ads") {
    return startMetaOAuth();
  }

  const config = PROVIDER_CONFIG[provider];
  if (config.authType === "oauth2") {
    return apiError(
      501,
      "NOT_IMPLEMENTED",
      "OAuth flow for this provider is implemented in a later step.",
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  // Build the zod schema from the provider's field config: every declared
  // field is a required non-empty string unless marked `optional` (e.g. a
  // webhook secret the form sends as "" when left blank), and unknown keys
  // are rejected.
  const fieldShape: Record<string, z.ZodType<string | undefined>> = {};
  for (const field of config.fields) {
    fieldShape[field.key] = field.optional
      ? z.string().trim().optional()
      : z
          .string({ error: `${field.label} is required.` })
          .trim()
          .min(1, `${field.label} is required.`);
  }
  const bodySchema = z.object({
    credentials: z.strictObject(fieldShape),
    external_account_id: z.string().trim().min(1).nullish(),
  });

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((issue) =>
        issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      )
      .join(" ");
    return apiError(400, "VALIDATION_ERROR", message);
  }

  // WhatsApp (spec 5.3 Path B): validate token + phone number id against the
  // Graph API before saving — `external_account_id` becomes the verified
  // display phone number rather than the raw WABA id.
  let whatsappDisplayNumber: string | null = null;
  if (provider === "whatsapp") {
    try {
      const client = new WhatsAppClient(
        parsed.data.credentials["token"]!,
        parsed.data.credentials["phone_number_id"]!,
      );
      const info = await client.getPhoneNumberInfo();
      whatsappDisplayNumber = info.display_phone_number || null;
    } catch (error) {
      return apiError(
        400,
        "VALIDATION_ERROR",
        error instanceof Error
          ? `Could not verify WhatsApp credentials: ${error.message}`
          : "Could not verify WhatsApp credentials.",
      );
    }
  }

  // ManyChat (spec 5.4): validate the API key against the Connect API before
  // saving — `external_account_id` becomes the connected page's name.
  let manychatPageName: string | null = null;
  if (provider === "manychat") {
    try {
      const client = new ManyChatClient(parsed.data.credentials["api_key"]!);
      const info = await client.getPageInfo();
      manychatPageName = info.name || null;
    } catch (error) {
      return apiError(
        400,
        "VALIDATION_ERROR",
        error instanceof Error
          ? `Could not verify the ManyChat API key: ${error.message}`
          : "Could not verify the ManyChat API key.",
      );
    }
  }

  // Leopards (spec 5.5.1): validate api_key/api_password against the
  // Leopards API before saving, using getAllCities — the same lightweight,
  // reliable endpoint already used elsewhere (city lookups for bookings) —
  // rather than getShipperDetails, whose response shape has proven finicky.
  // A bad key/password now surfaces Leopards' real error text instead of
  // silently saving as "Connected".
  let leopardsAccountLabel: string | null = null;
  if (provider === "leopards") {
    const client = new LeopardsClient(
      parsed.data.credentials["api_key"]!,
      parsed.data.credentials["api_password"]!,
    );
    try {
      await client.getCities();
    } catch (error) {
      return apiError(
        400,
        "VALIDATION_ERROR",
        error instanceof Error
          ? `Could not verify the Leopards credentials: ${error.message}`
          : "Could not verify the Leopards credentials.",
      );
    }

    // Best-effort lookup of the registered shipper's account name and
    // Leopards account/user number, so `external_account_id` shows something
    // more useful than the raw api_key. Deliberately non-blocking: this
    // endpoint's response shape can be finicky (e.g. extra required params
    // we don't know about), and a lookup failure here must never undo the
    // credential check that already passed above.
    try {
      const [shipper] = await client.getShipperDetails();
      if (shipper) {
        leopardsAccountLabel = [shipper.name, shipper.shipmentId ? `#${shipper.shipmentId}` : null]
          .filter(Boolean)
          .join(" · ");
      }
    } catch {
      // Ignore — the account label is cosmetic, not a credential check.
    }
  }

  // PostEx (spec 5.5.2): validate the token against the lightweight
  // Operational Cities endpoint before saving — previously PostEx had no
  // connect-time check at all, so a bad token silently saved as "Connected"
  // and only surfaced at the first real booking attempt.
  if (provider === "postex") {
    const token = parsed.data.credentials["token"]!;
    const pickupCodeInput = parsed.data.credentials["pickup_address_code"]?.trim();
    const client = new PostExClient(token, pickupCodeInput);
    try {
      await client.getOperationalCities();
      const addresses = await client.getPickupAddresses();
      const validCodes = addresses.map((a) => a.addressCode.trim()).filter(Boolean);
      if (pickupCodeInput) {
        const match = validCodes.some((c) => c.toLowerCase() === pickupCodeInput.toLowerCase());
        if (!match) {
          return apiError(
            400,
            "VALIDATION_ERROR",
            validCodes.length > 0
              ? `Pickup address code '${pickupCodeInput}' was not found in PostEx. Choose one of: ${validCodes.join(", ")}.`
              : `Pickup address code '${pickupCodeInput}' could not be verified — PostEx returned no pickup addresses for this token.`,
          );
        }
      } else if (validCodes.length === 0) {
        return apiError(
          400,
          "VALIDATION_ERROR",
          "PostEx token is valid but no pickup address was found. Create one in PostEx, then connect again and select its code.",
        );
      } else if (validCodes.length > 1) {
        return apiError(
          400,
          "VALIDATION_ERROR",
          `Select a pickup address code when connecting (PostEx returned ${validCodes.length}: ${validCodes.join(", ")}).`,
        );
      }
    } catch (error) {
      return apiError(
        400,
        "VALIDATION_ERROR",
        error instanceof Error
          ? `Could not verify the PostEx token: ${error.message}`
          : "Could not verify the PostEx token.",
      );
    }
  }

  let key: Buffer;
  try {
    key = getEncryptionKeyFromEnv();
  } catch (error) {
    return apiError(
      500,
      "SERVER_MISCONFIGURED",
      error instanceof Error ? error.message : "Encryption key unavailable.",
    );
  }
  // Drop blank optional fields (e.g. an unset webhook secret) rather than
  // storing an empty string — keeps `getConnectedLeopardsCredentials()`'s
  // truthiness checks simple.
  const credentialsToStore = Object.fromEntries(
    Object.entries(parsed.data.credentials).filter(([, value]) => value !== undefined && value !== ""),
  );
  const envelope = encryptCredentials(credentialsToStore, key);

  // WhatsApp's verified display number / ManyChat's page name / Leopards'
  // shipper name & account number, else the WABA id, doubles as the
  // external account id when none is given.
  const externalAccountId =
    parsed.data.external_account_id ??
    whatsappDisplayNumber ??
    manychatPageName ??
    leopardsAccountLabel ??
    parsed.data.credentials["waba_id"] ??
    null;

  const supabase = createClient();
  const values = {
    provider,
    display_name: config.displayName,
    status: "connected",
    auth_type: config.authType,
    credentials_encrypted: toByteaLiteral(envelope),
    external_account_id: externalAccountId,
    token_expires_at: null,
    last_error: null,
    connected_by: check.auth.profile.id,
  };

  // Upsert by provider. No UNIQUE constraint on the column, so do an explicit
  // find-then-update/insert (RLS makes both owner-only).
  let integrationId: string;
  let before: Record<string, unknown> | null = null;
  try {
    const existing = await findIntegrationRow(supabase, provider);
    if (existing) {
      before = { provider, status: existing.status, auth_type: existing.auth_type };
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
    return apiError(
      500,
      "DB_ERROR",
      error instanceof Error ? error.message : "Failed to save the integration.",
    );
  }

  // Audit (spec 9.6) — snapshot deliberately excludes credentials.
  await insertAuditLog(supabase, {
    user_id: check.auth.profile.id,
    action: "integration.connected",
    entity_type: "integration",
    entity_id: integrationId,
    before,
    after: {
      provider,
      status: "connected",
      auth_type: config.authType,
      external_account_id: externalAccountId,
    },
  });

  return NextResponse.json({
    ok: true,
    provider,
    status: "connected",
    external_account_id: externalAccountId,
  });
}

/**
 * Shopify OAuth initiation (spec 5.1 steps 1–2). Validates the shop domain,
 * stores a signed `state` nonce in an httpOnly cookie (CSRF guard, verified
 * by the callback) and returns the authorize URL for the client to redirect
 * to. No DB row is written yet — that happens in the callback after the
 * token exchange succeeds.
 */
async function startShopifyOAuth(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = z
    .object({ shop_domain: z.string().trim().min(1, "Shop domain is required.") })
    .safeParse(body);
  if (!parsed.success) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues.map((issue) => issue.message).join(" "),
    );
  }

  const shopDomain = normalizeShopDomain(parsed.data.shop_domain);
  if (!shopDomain) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      "Enter a valid Shopify shop domain, e.g. spunkstore.myshopify.com.",
    );
  }

  let env;
  try {
    env = getShopifyEnv();
  } catch (error) {
    return apiError(
      500,
      "SERVER_MISCONFIGURED",
      error instanceof Error ? error.message : "Shopify env vars missing.",
    );
  }

  const { nonce, cookieValue, maxAgeSeconds } = createStateCookie(
    shopDomain,
    env.apiSecret,
  );

  const response = NextResponse.json({
    redirect_url: buildAuthorizeUrl(shopDomain, nonce, env),
  });
  response.cookies.set(SHOPIFY_STATE_COOKIE, cookieValue, {
    httpOnly: true,
    secure: env.appUrl.startsWith("https://"),
    sameSite: "lax", // must survive the top-level redirect back from Shopify
    path: "/",
    maxAge: maxAgeSeconds,
  });
  return response;
}

/**
 * Meta OAuth initiation (spec 5.2 step 1). Stores a signed `state` nonce in
 * an httpOnly cookie (CSRF guard, verified by the callback) and returns the
 * Facebook Login dialog URL for the client to redirect to. No DB row is
 * written yet — that happens in the callback after the token exchange
 * succeeds.
 */
async function startMetaOAuth(): Promise<NextResponse> {
  let env;
  try {
    env = getMetaEnv(undefined, "meta_ads");
  } catch (error) {
    return apiError(
      500,
      "SERVER_MISCONFIGURED",
      error instanceof Error ? error.message : "Meta env vars missing.",
    );
  }

  const { nonce, cookieValue, maxAgeSeconds } = createMetaStateCookie(env.appSecret);

  const response = NextResponse.json({
    redirect_url: buildMetaAuthorizeUrl(nonce, env),
  });
  response.cookies.set(META_STATE_COOKIE, cookieValue, {
    httpOnly: true,
    secure: env.appUrl.startsWith("https://"),
    sameSite: "lax", // must survive the top-level redirect back from Facebook
    path: "/",
    maxAge: maxAgeSeconds,
  });
  return response;
}
