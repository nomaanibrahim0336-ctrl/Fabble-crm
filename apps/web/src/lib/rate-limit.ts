/**
 * Redis-backed fixed-window rate limiter for public webhook/inbound
 * endpoints (`/api/webhooks/*`, `/api/inbound/*`). These routes are exempted
 * from session auth in `middleware.ts` and rely solely on a signature/secret
 * header for authenticity — nothing previously capped request *volume*, so a
 * burst (malicious or a misbehaving upstream) could hit the DB/queue
 * unbounded. Reuses the same Redis instance as the BullMQ queues (`REDIS_URL`).
 *
 * Fixed-window via INCR + PEXPIRE: cheap, slightly bursty at window
 * boundaries — acceptable for this use case.
 *
 * Command thrift (Upstash free-tier quota): we used to PTTL on *every*
 * request after the first, doubling Redis spend on hot webhooks. Now TTL is
 * only read when self-healing a missing expiry (count === 2) or when the
 * caller is actually over the limit.
 *
 * Fails open (allows the request, logs the error) if Redis is unreachable:
 * an availability blip on the rate limiter must not become a dropped
 * Meta/Shopify webhook delivery.
 */

import IORedis from "ioredis";
import { buildRedisConnectionOptions, log } from "@fabble/shared";

interface RateLimitGlobal {
  __fabbleRateLimitConnection?: IORedis;
  __fabbleRateLimitMissingUrlWarned?: boolean;
}

const globalRef = globalThis as unknown as RateLimitGlobal;

function getConnection(): IORedis | null {
  const url = process.env.REDIS_URL;
  if (!url) {
    // Fails open by design when Redis is unreachable (see the module
    // header) -- but silently doing the same when REDIS_URL is simply
    // never configured in a deployment is a real operational risk with no
    // observability: every public webhook/inbound endpoint's rate
    // limiting is then permanently disabled with nothing surfacing it.
    // Warn loudly, once per process, so this shows up in deploy logs.
    if (!globalRef.__fabbleRateLimitMissingUrlWarned) {
      globalRef.__fabbleRateLimitMissingUrlWarned = true;
      log(
        "error",
        "rate-limit.config",
        "REDIS_URL is not set -- rate limiting on all public webhook/inbound endpoints is DISABLED. This is expected in local dev only; set REDIS_URL in every deployed environment.",
      );
    }
    return null;
  }
  if (!globalRef.__fabbleRateLimitConnection) {
    globalRef.__fabbleRateLimitConnection = new IORedis(
      url,
      buildRedisConnectionOptions(url, {
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        connectTimeout: 2_000,
        lazyConnect: false,
      }),
    );
    globalRef.__fabbleRateLimitConnection.on("error", (err) => {
      log("error", "rate-limit.redis", err.message);
    });
  }
  return globalRef.__fabbleRateLimitConnection;
}

/** Cheap IPv4/IPv6 shape check — not a full RFC validator, just enough to reject non-IP junk. */
const IP_SHAPE = /^[0-9a-fA-F.:]{2,45}$/;

function normalizeIp(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && IP_SHAPE.test(trimmed) ? trimmed : null;
}

/**
 * Best-effort client IP from standard proxy headers. On Vercel, `x-forwarded-for`
 * is set by their edge network from the real TCP connection (not verbatim
 * client input) with the true client as the first entry, and `x-real-ip` is a
 * single-value fallback set the same way — so both are trustworthy for this
 * platform's rate limiter, but the raw header content is still validated
 * against `IP_SHAPE` before use: an unvalidated value would let a malformed
 * or oversized header land straight in the Redis key and error logs.
 */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const firstForwarded = forwarded?.split(",")[0];
  return normalizeIp(firstForwarded) ?? normalizeIp(request.headers.get("x-real-ip")) ?? "unknown";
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
  const windowMs = windowSeconds * 1000;
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.pexpire(key, windowMs);
    } else if (count === 2) {
      // Self-heal once early in the window if the prior INCR lost its TTL
      // (process crash between INCR and PEXPIRE). Avoids a PTTL on every hit.
      const ttlMs = await redis.pttl(key);
      if (ttlMs === -1) await redis.pexpire(key, windowMs);
    }
    if (count > limit) {
      const ttlMs = await redis.pttl(key);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : windowMs) / 1000)),
      };
    }
    return { allowed: true };
  } catch (error) {
    log("error", "rate-limit.check", error instanceof Error ? error.message : String(error), { scope });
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
