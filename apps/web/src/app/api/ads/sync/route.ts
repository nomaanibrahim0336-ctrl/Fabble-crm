import { NextResponse } from "next/server";
import { syncJobName, SYNC_JOB_OPTIONS, type SyncJob } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { findIntegrationRow } from "@/lib/integrations";
import { getSyncJobsQueue } from "@/lib/queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/ads/sync (spec 5.2 / 6.6) — "Sync now" on the Meta Ads page.
 * Enqueues an `insights-sync` job for the connected `meta_ads` integration.
 * Open to `ads.write` (owner/manager), unlike the generic integrations sync
 * trigger which is owner-only.
 */
export async function POST() {
  const check = await requireRole("ads.write");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const row = await findIntegrationRow(supabase, "meta_ads");
  if (!row || row.status !== "connected") {
    return apiError(409, "NOT_CONNECTED", "Meta Ads must be connected before it can be synced.");
  }

  try {
    const job: SyncJob = { provider: "meta_ads", integrationId: row.id, mode: "insights-sync" };
    await getSyncJobsQueue().add(syncJobName("meta_ads", "insights-sync"), job, SYNC_JOB_OPTIONS);
  } catch (queueError) {
    return apiError(500, "QUEUE_ERROR", queueError instanceof Error ? queueError.message : "Failed to enqueue sync job.");
  }

  return NextResponse.json({
    ok: true,
    message: "Sync started — campaign spend and insights will refresh in the background.",
  });
}
