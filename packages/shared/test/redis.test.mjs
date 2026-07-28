// Unit tests for the shared ioredis connection-options builder (Upstash
// TLS-endpoint hardening). Runs against the compiled output, same
// convention as the rest of this package's tests.
import assert from "node:assert/strict";
import test from "node:test";

import { buildRedisConnectionOptions, isTlsRedisUrl } from "../dist/redis.js";

test("isTlsRedisUrl recognizes rediss:// (Upstash-style) URLs", () => {
  assert.equal(isTlsRedisUrl("rediss://default:pw@usw1-abc.upstash.io:6379"), true);
  assert.equal(isTlsRedisUrl("REDISS://example.com:6380"), true);
});

test("isTlsRedisUrl rejects plain redis:// URLs", () => {
  assert.equal(isTlsRedisUrl("redis://localhost:6379"), false);
});

test("buildRedisConnectionOptions enables tls for a rediss:// URL", () => {
  const options = buildRedisConnectionOptions("rediss://default:pw@usw1-abc.upstash.io:6379");
  assert.deepEqual(options.tls, {});
  assert.equal(options.family, 4);
});

test("buildRedisConnectionOptions omits tls for a plain redis:// URL", () => {
  const options = buildRedisConnectionOptions("redis://localhost:6379");
  assert.equal(options.tls, undefined);
});

test("buildRedisConnectionOptions applies caller overrides (e.g. BullMQ's maxRetriesPerRequest: null)", () => {
  const options = buildRedisConnectionOptions("redis://localhost:6379", {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  assert.equal(options.maxRetriesPerRequest, null);
  assert.equal(options.enableReadyCheck, false);
});

test("retryStrategy is capped exponential backoff, never exceeding 5s", () => {
  const options = buildRedisConnectionOptions("redis://localhost:6379");
  assert.equal(options.retryStrategy(1), 200);
  assert.equal(options.retryStrategy(10), 2_000);
  assert.equal(options.retryStrategy(100), 5_000);
});

test("reconnectOnError only triggers on READONLY errors", () => {
  const options = buildRedisConnectionOptions("redis://localhost:6379");
  assert.equal(options.reconnectOnError(new Error("READONLY You can't write")), true);
  assert.equal(options.reconnectOnError(new Error("ECONNRESET")), false);
});

test("BULLMQ_WORKER_OPTIONS keep Upstash idle polling coarse", async () => {
  const { BULLMQ_WORKER_OPTIONS } = await import("../dist/jobs.js");
  assert.ok(BULLMQ_WORKER_OPTIONS.drainDelay >= 30);
  assert.ok(BULLMQ_WORKER_OPTIONS.stalledInterval >= 60_000);
  assert.ok(BULLMQ_WORKER_OPTIONS.lockDuration >= 60_000);
});
