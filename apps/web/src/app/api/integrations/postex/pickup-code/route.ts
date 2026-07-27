import { NextResponse } from "next/server";
import { z } from "zod";
import {
  byteaToBuffer,
  decryptCredentials,
  encryptCredentials,
  getEncryptionKeyFromEnv,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { PostExClient } from "@fabble/couriers";
import { findIntegrationRow, insertAuditLog, toByteaLiteral } from "@/lib/integrations";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/integrations/postex/pickup-code — updates the saved PostEx pickup
 * warehouse code without re-entering the API token (fixes "INVALID PICKUP
 * ADDRESS CODE" booking errors when the wrong code was saved earlier).
 */
export async function POST(request: Request) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = z
    .object({
      pickup_address_code: z.string().trim().min(1, "Pickup address code is required."),
    })
    .safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  }

  const supabase = createClient();
  const row = await findIntegrationRow(supabase, "postex");
  if (!row || row.status !== "connected") {
    return apiError(503, "NOT_CONNECTED", "PostEx is not connected.");
  }

  const { data: credRow, error: credError } = await supabase
    .from("integrations")
    .select("id, credentials_encrypted")
    .eq("id", row.id)
    .maybeSingle<{ id: string; credentials_encrypted: string }>();
  if (credError || !credRow) {
    return apiError(500, "DB_ERROR", credError?.message ?? "Could not load PostEx credentials.");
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

  const envelope = byteaToBuffer(credRow.credentials_encrypted);
  const credentials = decryptCredentials(envelope, key) as Record<string, string>;
  const token = credentials.token;
  if (!token) {
    return apiError(503, "NOT_CONNECTED", "PostEx token is missing — reconnect PostEx.");
  }

  const pickupCode = parsed.data.pickup_address_code;
  const client = new PostExClient(token, pickupCode);
  const addresses = await client.getPickupAddresses();
  const validCodes = addresses.map((a) => a.addressCode.trim()).filter(Boolean);
  const match = validCodes.some((c) => c.toLowerCase() === pickupCode.toLowerCase());
  if (!match) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      validCodes.length > 0
        ? `'${pickupCode}' is not a PostEx pickup code for this account. Valid: ${validCodes.join(", ")}.`
        : "PostEx returned no pickup addresses — create one in PostEx first.",
    );
  }

  const canonical = validCodes.find((c) => c.toLowerCase() === pickupCode.toLowerCase()) ?? pickupCode;
  credentials.pickup_address_code = canonical;
  const nextEnvelope = encryptCredentials(credentials, key);

  const { error: updateError } = await supabase
    .from("integrations")
    .update({ credentials_encrypted: toByteaLiteral(nextEnvelope), last_error: null })
    .eq("id", credRow.id);
  if (updateError) {
    return apiError(500, "DB_ERROR", updateError.message);
  }

  await insertAuditLog(supabase, {
    user_id: check.auth.profile.id,
    action: "integration.postex_pickup_code_updated",
    entity_type: "integration",
    entity_id: credRow.id,
    after: { provider: "postex", pickup_address_code: canonical },
  });

  return NextResponse.json({ ok: true, pickup_address_code: canonical });
}
