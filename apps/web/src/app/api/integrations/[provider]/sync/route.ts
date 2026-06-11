import { NextResponse } from "next/server";
import { isProvider } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { findIntegrationRow } from "@/lib/integrations";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { provider: string };
}

/**
 * POST /api/integrations/:provider/sync — manual sync trigger (spec 8).
 *
 * The provider sync jobs themselves live in the worker and ship with the
 * per-provider steps; until then this endpoint validates that the provider
 * is connected and records the manual request by bumping `last_sync_at`
 * (which the Integrations page surfaces as "Last sync"). Once the worker
 * queues exist, this handler will additionally enqueue a sync job.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const { provider } = params;
  if (!isProvider(provider)) {
    return apiError(404, "UNKNOWN_PROVIDER", `Unknown provider: ${provider}`);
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

  if (!row || row.status !== "connected") {
    return apiError(
      409,
      "NOT_CONNECTED",
      `${provider} must be connected before it can be synced.`,
    );
  }

  const lastSyncAt = new Date().toISOString();
  const { error } = await supabase
    .from("integrations")
    .update({ last_sync_at: lastSyncAt })
    .eq("id", row.id);

  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  return NextResponse.json({
    ok: true,
    provider,
    last_sync_at: lastSyncAt,
    message:
      "Sync requested. Provider data sync runs in the worker once its sync jobs land in a later step.",
  });
}
