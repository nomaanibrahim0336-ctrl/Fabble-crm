import { NextResponse } from "next/server";
import { z } from "zod";

import { apiError, requireRole } from "@/lib/api-auth";
import { PostExClient } from "@fabble/couriers";

export const dynamic = "force-dynamic";

/**
 * POST /api/integrations/postex/pickup-addresses — lists merchant pickup
 * addresses for a token before saving credentials (Connect dialog picker).
 * Does not persist anything; used only to populate the pickup address code
 * dropdown during PostEx connect/reconnect.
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

  const parsed = z.object({ token: z.string().trim().min(1, "API token is required.") }).safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  }

  const client = new PostExClient(parsed.data.token);
  try {
    const addresses = await client.getPickupAddresses();
    return NextResponse.json({
      addresses: addresses.map((a) => ({
        addressCode: a.addressCode,
        cityName: a.cityName,
        address: a.address,
        contactPersonName: a.contactPersonName,
      })),
    });
  } catch (err) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      err instanceof Error ? err.message : "Could not load PostEx pickup addresses with this token.",
    );
  }
}
