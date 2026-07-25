/**
 * Shared HTTP transport for every courier API client.
 *
 * `fetch` has no default timeout: a courier endpoint that accepts the
 * connection and then never responds holds the request open until the
 * platform kills the whole invocation (Vercel: 10s hobby / 60s pro). One
 * stalled courier call could therefore consume an entire serverless
 * invocation's budget, and under a courier's partial outage that happens
 * on every booking attempt at once.
 *
 * Every courier client routes its `fetch` through here so the bound is
 * applied uniformly and can be tuned in one place.
 */

/**
 * Wall-clock budget for a single courier HTTP request.
 *
 * 8s sits below Vercel's 10s hobby ceiling (leaving room for our own
 * response handling) while staying well above these APIs' observed p99 —
 * Leopards' bulk endpoints are the slowest and still answer inside ~3s.
 */
export const COURIER_HTTP_TIMEOUT_MS = 8_000;

/** Thrown when a courier API fails to respond inside `COURIER_HTTP_TIMEOUT_MS`. */
export class CourierTimeoutError extends Error {
  constructor(courier: string, url: string, timeoutMs: number) {
    super(`${courier} API did not respond within ${timeoutMs}ms (${new URL(url).pathname}).`);
    this.name = "CourierTimeoutError";
  }
}

/**
 * `fetch` with a hard timeout. Callers pass their courier's name so a
 * timeout surfaces as an actionable message ("Leopards API did not
 * respond…") in booking results and audit logs rather than an opaque
 * `AbortError`.
 *
 * An explicit `init.signal` from the caller is respected and left alone;
 * only requests without one get the default timeout applied.
 */
export async function courierFetch(courier: string, url: string, init: RequestInit = {}): Promise<Response> {
  const signal = init.signal ?? AbortSignal.timeout(COURIER_HTTP_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal });
  } catch (error) {
    // AbortSignal.timeout() rejects with a TimeoutError DOMException;
    // an caller-supplied aborted signal surfaces as AbortError. Both mean
    // "no response", so both get the clearer message.
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new CourierTimeoutError(courier, url, COURIER_HTTP_TIMEOUT_MS);
    }
    throw error;
  }
}
