import { NextResponse } from "next/server";
import {
  byteaToBuffer,
  decryptCredentials,
  getEncryptionKeyFromEnv,
} from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { PostExClient } from "@fabble/couriers";
import { findIntegrationRow } from "@/lib/integrations";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/integrations/postex/pickup-settings — saved pickup warehouse code
 * plus the live merchant address list from PostEx (for the Integrations panel).
 */
export async function GET() {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const row = await findIntegrationRow(supabase, "postex");
  if (!row || row.status !== "connected") {
    return apiError(503, "NOT_CONNECTED", "PostEx is not connected.");
  }

  const { data: credRow, error: credError } = await supabase
    .from("integrations")
    .select("credentials_encrypted")
    .eq("id", row.id)
    .maybeSingle<{ credentials_encrypted: string }>();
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

  const savedCode = credentials.pickup_address_code?.trim() ?? "";

  try {
    const client = new PostExClient(token, savedCode || undefined);
    const addresses = await client.getPickupAddresses();
    let pickupAddressCode = savedCode;
    if (!pickupAddressCode) {
      try {
        pickupAddressCode = await client.getBookingPickupAddressCode();
      } catch {
        // leave empty — UI will prompt selection
      }
    }
    return NextResponse.json({
      pickup_address_code: pickupAddressCode || null,
      addresses: addresses.map((a) => ({
        addressCode: a.addressCode,
        cityName: a.cityName,
        address: a.address,
      })),
    });
  } catch (err) {
    return apiError(
      502,
      "COURIER_ERROR",
      err instanceof Error ? err.message : "Could not load PostEx pickup addresses.",
    );
  }
}
