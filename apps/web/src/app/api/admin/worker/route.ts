/**
 * GET  /api/admin/worker  — current worker mode + ECS running status
 * POST /api/admin/worker  — update mode (body: { mode: "auto"|"manual"|"off" })
 *                           or trigger a one-shot sync (body: { action: "sync" })
 */
import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getWorkerStatus, setWorkerDesiredCount } from "@/lib/aws/ecs";
import { runCourierPortalSync } from "@/lib/courier-portal-sync";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type WorkerMode = "auto" | "manual" | "off";

interface WorkerSettingsRow {
  mode: WorkerMode;
  updated_at: string;
}

async function getMode(): Promise<WorkerMode> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("worker_settings")
    .select("mode")
    .maybeSingle<WorkerSettingsRow>();
  return (data?.mode as WorkerMode) ?? "manual";
}

export async function GET() {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const [mode, status] = await Promise.all([getMode(), getWorkerStatus()]);

  return NextResponse.json({ mode, ...status });
}

export async function POST(request: Request) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  let body: { mode?: WorkerMode; action?: string };
  try {
    body = await request.json();
  } catch {
    return apiError(400, "BAD_REQUEST", "Invalid JSON body.");
  }

  const supabase = createAdminClient();

  // One-shot sync: start the worker (if off), let it drain the queue.
  // The worker's own idle-shutdown logic will stop it after the queue empties.
  if (body.action === "sync") {
    const mode = await getMode();
    if (mode !== "auto") {
      try {
        await setWorkerDesiredCount(1);
      } catch (err) {
        return apiError(
          500,
          "ECS_UPDATE_FAILED",
          err instanceof Error ? err.message : "Failed to start worker on ECS.",
        );
      }
    }

    const admin = createAdminClient();
    let portalSync: Awaited<ReturnType<typeof runCourierPortalSync>> | null = null;
    try {
      portalSync = await runCourierPortalSync(admin, `user:${check.auth.user.id}`);
    } catch (err) {
      return apiError(
        500,
        "SYNC_FAILED",
        err instanceof Error ? err.message : "Courier portal sync failed.",
      );
    }

    if (portalSync.couriers.length === 0) {
      return NextResponse.json({
        ok: true,
        message:
          "Worker started, but no Leopards/PostEx integration is connected — connect one in Settings → Integrations, then use Sync now on Courier.",
        portalSync,
      });
    }

    const postex = portalSync.couriers.find((c) => c.courier === "postex");
    const leopards = portalSync.couriers.find((c) => c.courier === "leopards");
    const parts: string[] = [];
    if (postex) {
      parts.push(
        `PostEx: scanned ${postex.scanned}, updated ${postex.updated}, imported ${postex.imported ?? 0}${postex.error ? ` (${postex.error})` : ""}`,
      );
    }
    if (leopards) {
      parts.push(
        `Leopards: scanned ${leopards.scanned}, updated ${leopards.updated}, imported ${leopards.imported ?? 0}${leopards.error ? ` (${leopards.error})` : ""}`,
      );
    }

    return NextResponse.json({
      ok: true,
      message: `Sync complete. ${parts.join(". ")}. Worker will stop when the queue is idle.`,
      portalSync,
    });
  }

  // Mode change
  const { mode } = body;
  if (!mode || !["auto", "manual", "off"].includes(mode)) {
    return apiError(400, "BAD_REQUEST", "mode must be 'auto', 'manual', or 'off'.");
  }

  // Persist the mode change.
  const { error } = await supabase
    .from("worker_settings")
    .update({ mode, updated_at: new Date().toISOString() })
    .eq("id", true);

  if (error) return apiError(500, "DB_ERROR", error.message);

  // Apply scaling side-effect on ECS immediately when mode changes from the dashboard.
  try {
    if (mode === "auto") {
      // Start once to drain any backlog / register schedulers; idle-shutdown
      // scales back to 0. Further work wakes via enqueue + cron tick.
      await setWorkerDesiredCount(1);
    } else {
      // manual + off: stop until Sync Now (manual) or Auto is selected.
      await setWorkerDesiredCount(0);
    }
  } catch (err) {
    return apiError(
      500,
      "ECS_UPDATE_FAILED",
      err instanceof Error ? err.message : "Failed to apply worker mode on ECS.",
    );
  }

  const status = await getWorkerStatus();
  return NextResponse.json({ ok: true, mode, ...status });
}
