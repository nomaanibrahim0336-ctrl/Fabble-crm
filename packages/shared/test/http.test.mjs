// Timeout behavior for outbound third-party API calls. Runs against the
// compiled output: `npm run build && npm test` in packages/shared.
import assert from "node:assert/strict";
import test from "node:test";

import { EXTERNAL_HTTP_TIMEOUT_MS, ExternalTimeoutError, fetchWithTimeout } from "../dist/http.js";

/** Swaps globalThis.fetch for the duration of `fn`. */
async function withFetch(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("passes a successful response through untouched", async () => {
  const response = await withFetch(
    async () => new Response("{}", { status: 200 }),
    () => fetchWithTimeout("WhatsApp", "https://example.test/x"),
  );
  assert.equal(response.status, 200);
});

test("attaches a timeout signal when the caller supplies none", async () => {
  let seen;
  await withFetch(
    async (_url, init) => {
      seen = init;
      return new Response("{}", { status: 200 });
    },
    () => fetchWithTimeout("Shopify", "https://example.test/x"),
  );
  assert.ok(seen.signal instanceof AbortSignal, "an AbortSignal must always be attached");
});

test("respects a caller-supplied signal rather than overriding it", async () => {
  const controller = new AbortController();
  let seen;
  await withFetch(
    async (_url, init) => {
      seen = init;
      return new Response("{}", { status: 200 });
    },
    () => fetchWithTimeout("Meta", "https://example.test/x", { signal: controller.signal }),
  );
  assert.equal(seen.signal, controller.signal);
});

test("preserves the caller's other init fields", async () => {
  let seen;
  await withFetch(
    async (_url, init) => {
      seen = init;
      return new Response("{}", { status: 200 });
    },
    () =>
      fetchWithTimeout("ManyChat", "https://example.test/x", {
        method: "POST",
        headers: { Authorization: "Bearer t" },
        body: '{"a":1}',
      }),
  );
  assert.equal(seen.method, "POST");
  assert.equal(seen.body, '{"a":1}');
  assert.equal(seen.headers.Authorization, "Bearer t");
});

test("converts a timed-out abort into a named, attributable error", async () => {
  // The failure this exists to prevent: an unresponsive provider hanging a
  // worker job forever, throwing nothing, and stalling its whole queue.
  const timeout = Object.assign(new Error("aborted"), { name: "TimeoutError" });
  await withFetch(
    async () => {
      throw timeout;
    },
    async () => {
      await assert.rejects(() => fetchWithTimeout("WhatsApp", "https://example.test/x"), ExternalTimeoutError);
    },
  );
});

test("names the service and the budget so a timeout is diagnosable from the message alone", async () => {
  const timeout = Object.assign(new Error("aborted"), { name: "AbortError" });
  await withFetch(
    async () => {
      throw timeout;
    },
    async () => {
      await assert.rejects(
        () => fetchWithTimeout("ManyChat", "https://example.test/x"),
        (err) =>
          err.message.includes("ManyChat") && err.message.includes(String(EXTERNAL_HTTP_TIMEOUT_MS)),
      );
    },
  );
});

test("honors an explicit timeout override in the error message", async () => {
  const timeout = Object.assign(new Error("aborted"), { name: "TimeoutError" });
  await withFetch(
    async () => {
      throw timeout;
    },
    async () => {
      await assert.rejects(
        () => fetchWithTimeout("Meta", "https://example.test/x", {}, 1234),
        (err) => err.message.includes("1234"),
      );
    },
  );
});

test("rethrows a non-abort network error unchanged", async () => {
  await withFetch(
    async () => {
      throw new Error("ECONNREFUSED");
    },
    async () => {
      await assert.rejects(
        () => fetchWithTimeout("Shopify", "https://example.test/x"),
        (err) => err.message === "ECONNREFUSED" && !(err instanceof ExternalTimeoutError),
      );
    },
  );
});

test("the default budget is a real bound, not effectively infinite", () => {
  assert.ok(EXTERNAL_HTTP_TIMEOUT_MS > 0);
  assert.ok(EXTERNAL_HTTP_TIMEOUT_MS <= 10_000, "must stay under a typical serverless invocation ceiling");
});
