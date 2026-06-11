import { NextResponse } from "next/server";
import { z } from "zod";
import {
  encryptCredentials,
  getEncryptionKeyFromEnv,
  isProvider,
  PROVIDER_CONFIG,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import {
  findIntegrationRow,
  insertAuditLog,
  toByteaLiteral,
} from "@/lib/integrations";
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
 * For oauth2 providers (shopify, meta_ads) this returns 501 — their redirect
 * flow ships in a later step.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const { provider } = params;
  if (!isProvider(provider)) {
    return apiError(404, "UNKNOWN_PROVIDER", `Unknown provider: ${provider}`);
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
  // field is a required non-empty string, unknown keys are rejected.
  const fieldShape: Record<string, z.ZodType<string>> = {};
  for (const field of config.fields) {
    fieldShape[field.key] = z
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
  const envelope = encryptCredentials(parsed.data.credentials, key);

  // WhatsApp's WABA id doubles as the external account id when none is given.
  const externalAccountId =
    parsed.data.external_account_id ??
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
