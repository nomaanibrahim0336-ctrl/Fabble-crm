import { NextResponse } from "next/server";

import { checkRedisHealth, checkS3Health, checkSupabaseHealth } from "@/lib/infra-health";

export const dynamic = "force-dynamic";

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
 */
export async function GET() {
  const [supabase, redis, s3] = await Promise.all([checkSupabaseHealth(), checkRedisHealth(), checkS3Health()]);
  const ok = supabase.ok && redis.ok;

  return NextResponse.json(
    {
      status: ok ? "ready" : "not_ready",
      checks: {
        supabase,
        redis,
        // `null` means S3 isn't configured for this deployment (optional backend).
        s3,
      },
    },
    { status: ok ? 200 : 503 },
  );
}
