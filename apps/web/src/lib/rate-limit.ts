/**
 * Redis-backed fixed-window rate limiter for public webhook/inbound
 * endpoints (`/api/webhooks/*`, `/api/inbound/*`). These routes are exempted
 * from session auth in `middleware.ts` and rely solely on a signature/secret
 * header for authenticity — nothing previously capped request *volume*, so a
 * burst (malicious or a misbehaving upstream) could hit the DB/queue
 * unbounded. Reuses the same Redis instance as the BullMQ queues (`REDIS_URL`).
 *
 * Fixed-window via INCR + PEXPIRE NX: cheap, no Lua needed, slightly bursty
 * at window boundaries — acceptable for this use case.
 *
 * Fails open (allows the request, logs the error) if Redis is unreachable:
 * an availability blip on the rate limiter must not become a dropped
 * Meta/Shopify webhook delivery.
 */

import IORedis from "ioredis";

interface RateLimitGlobal {
  __fabbleRateLimitConnection?: IORedis;
}

const globalRef = globalThis as unknown as RateLimitGlobal;

function getConnection(): IORedis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null;
  if (!globalRef.__fabbleRateLimitConnection) {
    globalRef.__fabbleRateLimitConnection = new IORedis(url, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      connectTimeout: 2_000,
      lazyConnect: false,
    });
    globalRef.__fabbleRateLimitConnection.on("error", (err) => {
      console.error(JSON.stringify({ at: "rate-limit.redis", level: "error", message: err.message }));
    });
  }
  return globalRef.__fabbleRateLimitConnection;
}

/** Best-effort client IP from standard proxy headers (Vercel/most LBs set `x-forwarded-for`). */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return (forwarded.split(",")[0] ?? "unknown").trim();
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds the caller should wait before retrying, only set when `allowed` is false. */
  retryAfterSeconds?: number;
}

/**
 * Checks and increments the counter for `scope:ip` within a fixed window.
 * `scope` should be a stable identifier per endpoint (e.g. "webhooks:whatsapp").
 */
export async function checkRateLimit(
  scope: string,
  ip: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const redis = getConnection();
  if (!redis) return { allowed: true };

  const key = `ratelimit:${scope}:${ip}`;
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.pexpire(key, windowSeconds * 1000);
    }
    if (count > limit) {
      const ttlMs = await redis.pttl(key);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : windowSeconds * 1000) / 1000)) };
    }
    return { allowed: true };
  } catch (error) {
    console.error(
      JSON.stringify({
        at: "rate-limit.check",
        level: "error",
        message: error instanceof Error ? error.message : String(error),
        scope,
      }),
    );
    return { allowed: true };
  }
}

/** 429 response shaped like the rest of the API's error envelope (spec section 8), plus Retry-After. */
export function rateLimitResponse(retryAfterSeconds: number): Response {
  return new Response(
    JSON.stringify({ error: { code: "RATE_LIMITED", message: "Too many requests." } }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": String(retryAfterSeconds),
      },
    },
  );
}
