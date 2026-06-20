import { NextResponse } from "next/server";
import { isProvider, syncJobName, SYNC_JOB_OPTIONS, type SyncJob } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { findIntegrationRow } from "@/lib/integrations";
import { getSyncJobsQueue } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { provider: string };
}

/** Providers with a worker-side `sync-jobs` handler (spec 5C / 5.2). */
const SYNC_CAPABLE_PROVIDERS = new Set(["shopify", "meta_ads"]);

/** The `sync-jobs` mode each provider's "Sync now" button enqueues. */
const SYNC_MODE_BY_PROVIDER: Record<string, SyncJob["mode"]> = {
  shopify: "backfill",
  meta_ads: "insights-sync",
};

/**
 * POST /api/integrations/:provider/sync — manual sync trigger (spec 8).
 *
 * Validates that the provider is connected, bumps `last_sync_at` (which the
 * Integrations page surfaces as "Last sync"), and — for providers with a
 * worker-side sync handler (currently Shopify, spec 5C) — enqueues a
 * `sync-jobs` backfill job.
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
  const updates: Record<string, unknown> = { last_sync_at: lastSyncAt };

  // Backfill the shipper account name & Leopards account/user number for
  // integrations connected before this label existed — keeps "Account: ..."
  // on the Integrations card accurate without requiring a reconnect.
  if (provider === "leopards" && !row.external_account_id) {
    try {
      const leopards = await getConnectedLeopardsClient(supabase);
      const [shipper] = (await leopards?.getShipperDetails()) ?? [];
      if (shipper) {
        updates.external_account_id = [shipper.name, shipper.shipmentId ? `#${shipper.shipmentId}` : null]
          .filter(Boolean)
          .join(" · ");
      }
    } catch {
      // Best-effort label backfill — a failure here must not block the sync.
    }
  }

  const { error } = await supabase.from("integrations").update(updates).eq("id", row.id);

  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  if (!SYNC_CAPABLE_PROVIDERS.has(provider)) {
    return NextResponse.json({
      ok: true,
      provider,
      last_sync_at: lastSyncAt,
      message: "Sync requested. Provider data sync runs in the worker once its sync jobs land in a later step.",
    });
  }

  try {
    const mode = SYNC_MODE_BY_PROVIDER[provider] ?? "backfill";
    const job: SyncJob = { provider, integrationId: row.id, mode };
    await getSyncJobsQueue().add(syncJobName(provider, mode), job, SYNC_JOB_OPTIONS);
  } catch (queueError) {
    return apiError(
      500,
      "QUEUE_ERROR",
      queueError instanceof Error ? queueError.message : "Failed to enqueue sync job.",
    );
  }

  return NextResponse.json({
    ok: true,
    provider,
    last_sync_at: lastSyncAt,
    message: "Sync started — products, customers, orders and inventory will refresh in the background.",
  });
}
