import IORedis from "ioredis";
import { buildRedisConnectionOptions } from "@fabble/shared";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

/**
 * Shared Redis connection for BullMQ, tuned for a managed TLS endpoint
 * (Upstash's `rediss://` URLs) as well as plain local `redis://` in dev —
 * see `@fabble/shared`'s `redis.ts` for why (idle-connection drops, IPv6
 * DNS flakiness). `maxRetriesPerRequest: null` is required by BullMQ
 * workers.
 */
export function createRedisConnection(): IORedis {
  return new IORedis(
    REDIS_URL,
    buildRedisConnectionOptions(REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    }),
  );
}
