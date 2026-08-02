import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getLiveQueueJobCounts } from "@/lib/queue";
import { resolveWorkerWakeBackend } from "@/lib/worker-wake";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/queues — BullMQ depths + load/wake posture for System Health.
 */
export async function GET() {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  try {
    const supabase = createAdminClient();
    const [{ data: workerRow }, stranded, failed, queues] = await Promise.all([
      supabase.from("worker_settings").select("mode").eq("id", true).maybeSingle<{ mode: string }>(),
      supabase
        .from("webhook_events")
        .select("id", { count: "exact", head: true })
        .eq("status", "received"),
      supabase
        .from("webhook_events")
        .select("id", { count: "exact", head: true })
        .eq("status", "failed"),
      getLiveQueueJobCounts(),
    ]);

    return NextResponse.json({
      queues,
      worker_mode: workerRow?.mode ?? "manual",
      wake_backend: resolveWorkerWakeBackend(),
      cron_secret_configured: Boolean(process.env.CRON_SECRET?.trim()),
      worker_wake_url_configured: Boolean(process.env.WORKER_WAKE_URL?.trim()),
      stranded_received: stranded.count ?? 0,
      dlq_failed: failed.count ?? 0,
      checked_at: new Date().toISOString(),
    });
  } catch (err) {
    return apiError(500, "QUEUE_METRICS_FAILED", err instanceof Error ? err.message : "Failed to read queues.");
  }
}
