import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — liveness probe. Confirms the process can respond at
 * all; deliberately checks nothing external (Supabase/Redis) -- that's
 * what /api/ready is for. A load balancer/orchestrator uses this to
 * detect a hung/crashed process, not a degraded dependency. No session
 * auth (see middleware.ts's PUBLIC_PAGES) since the caller has no cookie.
 */
export async function GET() {
  return NextResponse.json({ status: "ok" });
}
