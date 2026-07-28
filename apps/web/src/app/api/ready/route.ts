import { NextResponse } from "next/server";
import { createLogger } from "@fabble/shared";

import { checkRedisHealth, checkS3Health, checkSupabaseHealth, type HealthCheckResult } from "@/lib/infra-health";

export const dynamic = "force-dynamic";

const log = createLogger("api.ready");

/**
 * GET /api/ready — readiness probe. Unlike /api/health (process is up),
 * this genuinely exercises every hard/optional dependency a request or job
 * ultimately needs: Supabase (a real bounded query), Redis/Upstash (a real
 * PING) and, when `AWS_S3_BUCKET` is configured, AWS S3 (a real
 * HeadBucket) — not just "client constructed without throwing" or "URL is
 * set". Returns 503 if any *required* check fails, so a deploy's health
 * gate can distinguish "up" from "up but broken". S3 is optional (branding
 * uploads fall back to Supabase Storage when unset), so an unreachable S3
 * is reported for visibility but does not fail readiness on its own.
 *
 * This route is unauthenticated by necessity (a deploy platform's health
 * gate has no session) and internet-reachable, so unlike Settings ->
 * System Health — which calls the same lib/infra-health checks directly and
 * shows the real `error` string to a logged-in owner/manager — the detail
 * here is stripped to a bare ok/down per check. The raw message (which can
 * include Supabase/Redis/S3 hostnames, ports and DSN fragments) is logged
 * server-side instead of returned to an anonymous caller.
 */
export async function GET() {
  const [supabase, redis, s3] = await Promise.all([checkSupabaseHealth(), checkRedisHealth(), checkS3Health()]);
  const ok = supabase.ok && redis.ok;

  if (!supabase.ok) log("warn", "readiness check failed: supabase", { error: supabase.error });
  if (!redis.ok) log("warn", "readiness check failed: redis", { error: redis.error });
  if (s3 && !s3.ok) log("warn", "readiness check failed: s3", { error: s3.error });

  return NextResponse.json(
    {
      status: ok ? "ready" : "not_ready",
      checks: {
        supabase: redact(supabase),
        redis: redact(redis),
        // `null` means S3 isn't configured for this deployment (optional backend).
        s3: s3 ? redact(s3) : null,
      },
    },
    { status: ok ? 200 : 503 },
  );
}

/** Strips the raw dependency error string, keeping only pass/fail for this unauthenticated, internet-facing response. */
function redact(check: HealthCheckResult): { ok: boolean } {
  return { ok: check.ok };
}
