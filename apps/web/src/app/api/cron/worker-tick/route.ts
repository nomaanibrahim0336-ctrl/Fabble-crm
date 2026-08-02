import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

import { apiError } from "@/lib/api-auth";
import { ensureWorkerAwake } from "@/lib/worker-wake";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/cron/worker-tick — periodic wake for Auto mode.
 *
 * BullMQ job schedulers (courier poll, abandoned cart, reconcile, …) only
 * fire while a worker process is alive. With Auto sleeping when idle (to
 * spare Upstash commands), this cron briefly scales the worker to 1 so
 * overdue schedules and any queued jobs drain, then idle-shutdown scales
 * back to 0.
 *
 * Vercel Hobby allows at most one cron per day (`apps/web/vercel.json`: `0 6 * * *` UTC).
 * Secure with `CRON_SECRET` (Vercel Cron sends `Authorization: Bearer …`).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return apiError(503, "NOT_CONFIGURED", "CRON_SECRET is not set.");
  }

  const header = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return apiError(401, "UNAUTHORIZED", "Invalid cron secret.");
  }

  const supabase = createAdminClient();
  const { data } = await supabase
    .from("worker_settings")
    .select("mode")
    .eq("id", true)
    .maybeSingle<{ mode: string }>();
  const mode = data?.mode ?? "manual";

  if (mode !== "auto") {
    return NextResponse.json({
      ok: true,
      woke: false,
      mode,
      message: "Cron tick skipped — worker mode is not Auto.",
    });
  }

  const result = await ensureWorkerAwake({
    reason: "cron-tick",
    force: true,
    ignoreDebounce: true,
  });

  return NextResponse.json({
    ok: true,
    woke: result.woke,
    mode,
    backend: result.backend,
    message: result.woke
      ? "Worker woken for scheduled/queued work; it will sleep again when idle."
      : result.reason === "no-wake-backend"
        ? "Wake skipped — configure ECS_* or WORKER_WAKE_URL."
        : `Wake skipped (${result.reason}).`,
  });
}
