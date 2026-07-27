/**
 * Shared ioredis connection-options builder (spec 3/10's queue broker).
 *
 * Every call site across the monorepo (`apps/worker/src/connection.ts`,
 * `apps/web/src/lib/queue.ts`, `apps/web/src/lib/rate-limit.ts`, the
 * `/api/ready` probe) constructed its own bare `new IORedis(url, {...})`
 * with slightly different option sets. That was fine against a local
 * `redis://localhost`, but a managed TLS endpoint like Upstash's
 * `rediss://` URL has a few footguns none of those call sites individually
 * guarded against:
 *
 * - Upstash's free/pay-as-you-go tiers close idle TCP connections
 *   aggressively; without a bounded reconnect strategy, ioredis's default
 *   behaviour can leave a "warm" serverless module-scope connection
 *   (see queue.ts's header comment on why the connection is cached on
 *   `globalThis`) permanently dead until the process restarts.
 * - Some serverless regions resolve Upstash's hostname to an AAAA (IPv6)
 *   record that times out even though the A (IPv4) record works — forcing
 *   `family: 4` sidesteps that instead of failing intermittently.
 * - `rediss://` already tells ioredis to speak TLS, but Upstash's endpoint
 *   needs it explicit for some ioredis versions before the handshake is
 *   attempted — passing `tls: {}` for that scheme is unambiguous.
 *
 * This module has zero runtime imports (it returns a plain options object,
 * not an `IORedis` instance) specifically so it stays dependency-free and
 * safe to import from anywhere in the `@fabble/shared` barrel, including
 * code paths reachable from client components — it does no I/O and pulls
 * in no Node built-ins.
 */

export interface RedisConnectionOverrides {
  /** BullMQ workers require `null`; producers/rate-limiters typically want a small finite number. */
  maxRetriesPerRequest?: number | null;
  enableReadyCheck?: boolean;
  connectTimeout?: number;
  lazyConnect?: boolean;
}

export interface RedisConnectionOptions {
  connectTimeout: number;
  family: number;
  tls?: Record<string, never>;
  retryStrategy: (times: number) => number;
  reconnectOnError: (err: Error) => boolean;
  maxRetriesPerRequest?: number | null;
  enableReadyCheck?: boolean;
  lazyConnect?: boolean;
}

/** True for `rediss://...` (TLS) URLs — Upstash and most other managed Redis providers issue these. */
export function isTlsRedisUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith("rediss://");
}

/**
 * Builds ioredis connection options tuned for a managed/TLS Redis endpoint
 * (Upstash) while remaining correct against a plain local `redis://` URL.
 * Pass the result as the second argument to `new IORedis(url, options)`.
 */
export function buildRedisConnectionOptions(
  url: string,
  overrides: RedisConnectionOverrides = {},
): RedisConnectionOptions {
  return {
    connectTimeout: 10_000,
    family: 4,
    ...(isTlsRedisUrl(url) ? { tls: {} } : {}),
    // Capped exponential backoff: fast reconnects to start, never longer
    // than 5s between attempts, retried indefinitely (BullMQ workers should
    // never give up reconnecting on their own).
    retryStrategy(times: number) {
      return Math.min(times * 200, 5_000);
    },
    // A stale connection cached across serverless invocations (see
    // queue.ts/rate-limit.ts) can end up pointed at a replica that just
    // stepped down; reconnecting on READONLY lets ioredis re-resolve.
    reconnectOnError(err: Error) {
      return err.message.includes("READONLY");
    },
    ...overrides,
  };
}
