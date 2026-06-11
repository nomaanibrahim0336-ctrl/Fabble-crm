import { NextResponse } from "next/server";
import {
  encryptCredentials,
  getEncryptionKeyFromEnv,
  isProvider,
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
 * POST /api/integrations/:provider/disconnect (spec 8).
 *
 * Marks the integration disconnected and destroys the stored secrets by
 * overwriting `credentials_encrypted` with an encrypted empty object (the
 * column is NOT NULL, so an "empty envelope" stands in for a wipe).
 */
export async function POST(_request: Request, { params }: RouteContext) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const { provider } = params;
  if (!isProvider(provider)) {
    return apiError(404, "UNKNOWN_PROVIDER", `Unknown provider: ${provider}`);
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

  const supabase = createClient();
  let row;
  try {
    row = await findIntegrationRow(supabase, provider);
  } catch (error) {
    return apiError(
      500,
      "DB_ERROR",
      error instanceof Error ? error.message : "Failed to load the integration.",
    );
  }

  if (!row || row.status === "disconnected") {
    return apiError(
      409,
      "NOT_CONNECTED",
      `${provider} is not connected, so there is nothing to disconnect.`,
    );
  }

  const { error } = await supabase
    .from("integrations")
    .update({
      status: "disconnected",
      // Credential wipe: encrypted-empty envelope keeps the NOT NULL bytea
      // column satisfied while destroying the previous secrets.
      credentials_encrypted: toByteaLiteral(encryptCredentials({}, key)),
      token_expires_at: null,
      last_error: null,
    })
    .eq("id", row.id);

  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  await insertAuditLog(supabase, {
    user_id: check.auth.profile.id,
    action: "integration.disconnected",
    entity_type: "integration",
    entity_id: row.id,
    before: {
      provider,
      status: row.status,
      auth_type: row.auth_type,
      external_account_id: row.external_account_id,
    },
    after: { provider, status: "disconnected" },
  });

  return NextResponse.json({ ok: true, provider, status: "disconnected" });
}
