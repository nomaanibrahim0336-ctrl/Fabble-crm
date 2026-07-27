import IORedis from "ioredis";
import { buildRedisConnectionOptions } from "@fabble/shared";

import { checkS3Connectivity, getS3ConfigFromEnv } from "@/lib/aws/s3";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Real connectivity checks for the three backing services this app depends
 * on — Supabase (Postgres/auth), Redis (Upstash, BullMQ + the rate
 * limiter) and, when configured, AWS S3 — shared between `/api/ready`
 * (machine-readable, for a deploy platform's health gate) and Settings →
 * System Health (human-readable, for an operator). Each check genuinely
 * exercises the dependency (a bounded query / PING / HeadBucket) rather
 * than just confirming a client object constructed without throwing.
 */

const CHECK_TIMEOUT_MS = 3_000;

export interface HealthCheckResult {
  ok: boolean;
  error?: string;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

export async function checkSupabaseHealth(): Promise<HealthCheckResult> {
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

export async function checkRedisHealth(): Promise<HealthCheckResult> {
  const url = process.env.REDIS_URL;
  if (!url) return { ok: false, error: "REDIS_URL is not configured." };

  const client = new IORedis(
    url,
    buildRedisConnectionOptions(url, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      connectTimeout: CHECK_TIMEOUT_MS,
      lazyConnect: true,
    }),
  );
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
 * Returns `null` (not a failing result) when S3 isn't configured — it's an
 * optional backend, so "not configured" is a distinct, non-error state
 * both `/api/ready` and the System Health page render differently from
 * "configured but unreachable".
 */
export async function checkS3Health(): Promise<HealthCheckResult | null> {
  const config = getS3ConfigFromEnv();
  if (!config) return null;
  return withTimeout(checkS3Connectivity(config), CHECK_TIMEOUT_MS, "s3").catch((err) => ({
    ok: false,
    error: err instanceof Error ? err.message : "S3 check failed.",
  }));
}
