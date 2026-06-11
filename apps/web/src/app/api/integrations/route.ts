import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { listIntegrations } from "@/lib/integrations";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/integrations — connection status for all nine providers (spec 8).
 *
 * Providers without a row in `integrations` are returned as `disconnected`.
 * Credentials (even encrypted) are never included. Owner-only — both via
 * `requireRole` here and via RLS on the table itself.
 */
export async function GET() {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  try {
    const integrations = await listIntegrations(createClient());
    return NextResponse.json({ integrations });
  } catch (error) {
    return apiError(
      500,
      "DB_ERROR",
      error instanceof Error ? error.message : "Failed to load integrations.",
    );
  }
}
