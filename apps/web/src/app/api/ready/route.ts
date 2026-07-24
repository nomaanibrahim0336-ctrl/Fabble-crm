import { NextResponse } from "next/server";
import IORedis from "ioredis";

import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const CHECK_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

async function checkSupabase(): Promise<{ ok: boolean; error?: string }> {
  try {
    const admin = createAdminClient();
    const { error } = await withTimeout(
      (async () => admin.from("app_settings").select("id").limit(1).maybeSingle())(),
      CHECK_TIMEOUT_MS,
      "supabase",
    );
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Supabase check failed." };
  }
}

async function checkRedis(): Promise<{ ok: boolean; error?: string }> {
  const url = process.env.REDIS_URL;
  if (!url) return { ok: false, error: "REDIS_URL is not configured." };

  const client = new IORedis(url, {
    maxRetriesPerRequest: 1,
    enableReadyCheck: false,
    connectTimeout: CHECK_TIMEOUT_MS,
    lazyConnect: true,
  });
  try {
    await withTimeout(client.connect(), CHECK_TIMEOUT_MS, "redis connect");
    const pong = await withTimeout(client.ping(), CHECK_TIMEOUT_MS, "redis ping");
    return pong === "PONG" ? { ok: true } : { ok: false, error: `Unexpected PING reply: ${pong}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Redis check failed." };
  } finally {
    client.disconnect();
  }
}

/**
 * GET /api/ready — readiness probe. Unlike /api/health (process is up),
 * this genuinely exercises the two hard dependencies every request/job
 * ultimately needs: Supabase (a real bounded query, not just "client
 * constructed without throwing") and Redis (a real PING, not just "URL is
 * set"). Returns 503 if either is down/unreachable/misconfigured, so a
 * deploy's health gate can actually distinguish "up" from "up but broken"
 * instead of conflating them.
 */
export async function GET() {
  const [supabase, redis] = await Promise.all([checkSupabase(), checkRedis()]);
  const ok = supabase.ok && redis.ok;

  return NextResponse.json(
    { status: ok ? "ready" : "not_ready", checks: { supabase, redis } },
    { status: ok ? 200 : 503 },
  );
}
