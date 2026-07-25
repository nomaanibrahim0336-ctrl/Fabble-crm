// Unit tests for the shared structured logger.
// Runs against the compiled output: `npm run build && npm test` in
// packages/shared (or `npm test --workspace=@fabble/shared` from the root).
import assert from "node:assert/strict";
import test from "node:test";

import { createLogger, createTraceId, log } from "../dist/logger.js";

/** Captures whatever the given console method emits while `fn` runs. */
function capture(method, fn) {
  const original = console[method];
  const lines = [];
  console[method] = (line) => lines.push(line);
  try {
    fn();
  } finally {
    console[method] = original;
  }
  return lines;
}

test("log emits a single line of parseable JSON", () => {
  const [line] = capture("log", () => log("info", "test.subsystem", "hello"));
  const parsed = JSON.parse(line);
  assert.equal(parsed.level, "info");
  assert.equal(parsed.at, "test.subsystem");
  assert.equal(parsed.message, "hello");
});

test("log always stamps a timestamp", () => {
  const [line] = capture("log", () => log("info", "test.subsystem", "hello"));
  const { timestamp } = JSON.parse(line);
  assert.ok(timestamp, "every log line must carry a timestamp");
  assert.ok(!Number.isNaN(Date.parse(timestamp)), "timestamp must be parseable");
});

test("log merges context fields at the top level for grep-ability", () => {
  const [line] = capture("log", () => log("info", "test.subsystem", "hello", { orderId: "o1", count: 3 }));
  const parsed = JSON.parse(line);
  assert.equal(parsed.orderId, "o1");
  assert.equal(parsed.count, 3);
});

test("log routes each level to the matching console method", () => {
  assert.equal(capture("error", () => log("error", "a", "m")).length, 1);
  assert.equal(capture("warn", () => log("warn", "a", "m")).length, 1);
  assert.equal(capture("log", () => log("info", "a", "m")).length, 1);
  assert.equal(capture("log", () => log("debug", "a", "m")).length, 1);
});

test("createLogger binds the subsystem path so call sites omit it", () => {
  const scoped = createLogger("worker.shopify");
  const [line] = capture("log", () => scoped("info", "order synced", { orderId: "o1" }));
  const parsed = JSON.parse(line);
  assert.equal(parsed.at, "worker.shopify");
  assert.equal(parsed.message, "order synced");
  assert.equal(parsed.orderId, "o1");
});

test("createLogger output is schema-identical to log — the point of consolidating", () => {
  // Five modules previously hand-rolled their own logger with a divergent
  // shape (notably no timestamp). A bound logger must be indistinguishable
  // from the direct call apart from values.
  const scoped = createLogger("worker.meta_ads");
  const [boundLine] = capture("warn", () => scoped("warn", "m", { k: 1 }));
  const [directLine] = capture("warn", () => log("warn", "worker.meta_ads", "m", { k: 1 }));
  const bound = JSON.parse(boundLine);
  const direct = JSON.parse(directLine);
  delete bound.timestamp;
  delete direct.timestamp;
  assert.deepEqual(bound, direct);
});

test("createLogger works with no context argument", () => {
  const scoped = createLogger("worker.whatsapp");
  const [line] = capture("log", () => scoped("info", "no context"));
  assert.equal(JSON.parse(line).at, "worker.whatsapp");
});

test("separate bound loggers do not leak their paths into each other", () => {
  const a = createLogger("subsystem.a");
  const b = createLogger("subsystem.b");
  const [lineA] = capture("log", () => a("info", "m"));
  const [lineB] = capture("log", () => b("info", "m"));
  assert.equal(JSON.parse(lineA).at, "subsystem.a");
  assert.equal(JSON.parse(lineB).at, "subsystem.b");
});

test("createTraceId returns distinct, URL-safe ids", () => {
  const ids = new Set(Array.from({ length: 500 }, () => createTraceId()));
  assert.equal(ids.size, 500, "concurrent operations must get visibly distinct ids");
  for (const id of ids) {
    assert.match(id, /^[a-z0-9-]+$/, "trace ids must be URL-safe");
  }
});
