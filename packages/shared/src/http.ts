/**
 * Timeout-bounded `fetch` for outbound third-party API calls.
 *
 * Node's `fetch` has no default timeout. An endpoint that accepts the TCP
 * connection and then never responds holds the call open until the OS-level
 * timeout (minutes, or indefinitely against a black-holed connection).
 *
 * The failure that makes this urgent is queue starvation, not latency: the
 * worker's BullMQ workers run at a low concurrency, so a single hung call
 * inside a job occupies that slot indefinitely. Every other job on that
 * queue — scheduled summaries, cart-abandoned scans, message sends — stops,
 * and because the call never rejects, nothing throws, no job is marked
 * failed, and nothing reaches the error tracker. The queue simply goes
 * quiet, which is the hardest failure mode to notice.
 *
 * `packages/couriers/src/http.ts` solves the same problem for courier APIs
 * and adds a per-courier circuit breaker on top, because a courier outage is
 * both common and worth failing fast on in bulk-booking loops. This is the
 * smaller, shared primitive: a hard deadline, nothing else.
 */

/**
 * Wall-clock budget for one third-party API request. Matches
 * `COURIER_HTTP_TIMEOUT_MS`: comfortably above these APIs' observed p99, and
 * below the platform invocation ceiling for the routes that call them, so
 * our own error surfaces rather than the platform's.
 */
export const EXTERNAL_HTTP_TIMEOUT_MS = 8_000;

/** Thrown when a third-party API fails to respond inside the deadline. */
export class ExternalTimeoutError extends Error {
  constructor(service: string, timeoutMs: number) {
    super(`${service} API did not respond within ${timeoutMs}ms.`);
    this.name = "ExternalTimeoutError";
  }
}

/**
 * `fetch` with a hard deadline. A caller-supplied `signal` is respected as-is
 * (the caller has its own cancellation policy); otherwise a timeout signal is
 * attached. `service` only labels the error — pass the provider's name so a
 * timeout is attributable without reading a stack trace.
 */
export async function fetchWithTimeout(
  service: string,
  url: string,
  init: RequestInit = {},
  timeoutMs: number = EXTERNAL_HTTP_TIMEOUT_MS,
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    // Undici reports a timed-out AbortSignal as TimeoutError and an
    // explicitly aborted one as AbortError; both surface here as a generic
    // failure that reads like a network error unless translated.
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new ExternalTimeoutError(service, timeoutMs);
    }
    throw error;
  }
}
