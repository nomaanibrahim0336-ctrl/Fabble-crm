/**
 * Shared HTTP transport for every courier API client: a hard request
 * timeout plus a per-courier circuit breaker.
 *
 * `fetch` has no default timeout: a courier endpoint that accepts the
 * connection and then never responds holds the request open until the
 * platform kills the whole invocation (Vercel: 10s hobby / 60s pro). One
 * stalled courier call could therefore consume an entire serverless
 * invocation's budget, and under a courier's partial outage that happens
 * on every booking attempt at once.
 *
 * Every courier client routes its `fetch` through here so both bounds are
 * applied uniformly and can be tuned in one place.
 */

import { log, type ShipmentStatus } from "@fabble/shared";

/**
 * Wall-clock budget for a single courier HTTP request.
 *
 * 8s sits below Vercel's 10s hobby ceiling (leaving room for our own
 * response handling) while staying well above these APIs' observed p99 —
 * Leopards' bulk endpoints are the slowest and still answer inside ~3s.
 */
export const COURIER_HTTP_TIMEOUT_MS = 8_000;

/** Consecutive failures before the breaker opens and calls fail fast. */
export const CIRCUIT_FAILURE_THRESHOLD = 5;

/** How long an open breaker rejects calls before allowing one probe through. */
export const CIRCUIT_COOLDOWN_MS = 30_000;

/** Consecutive successes (while half-open) needed to fully close the breaker. */
export const CIRCUIT_SUCCESS_THRESHOLD = 2;

/** A single tracking-history entry, normalized to the same shape across every courier's `track()` method. */
export interface TrackingUpdate {
  status: ShipmentStatus;
  /** False when the courier's raw status could not be mapped reliably. */
  statusKnown?: boolean;
  statusRaw: string;
  description: string;
  timestamp: string;
}

/** Keep only valid timestamps actually supplied by the courier. */
export function courierTimestamp(value: string | null | undefined): string | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/**
 * Appends one observed status to a shipment's `tracking_history`.
 *
 * The scheduled reconcilers work from a courier's *bulk* status list
 * (PostEx `get-all-order`, Leopards `getLastStatusByDateRange`), which
 * reports each consignment's current status and no scan history — unlike a
 * per-CN `track()` call, which returns the full journey. So the journey they
 * can build is the sequence of transitions they actually observed, one entry
 * per change.
 *
 * Until this existed the reconcilers wrote `status`/`status_raw` and dropped
 * the rest, so `tracking_history` stayed `[]` on every shipment forever and
 * the courier detail page's journey was permanently empty unless someone
 * clicked "Refresh tracking" by hand on that one shipment.
 *
 * Skips the write when the tail already records the same status, raw
 * status, and description. The callers only invoke this on a detected change, so that is
 * belt-and-braces — but this array is unbounded and polled every few minutes
 * forever, and an append-per-poll is precisely how it would grow without
 * limit.
 */
export function appendObservedStatus(existing: unknown, update: TrackingUpdate): TrackingUpdate[] {
  const history: TrackingUpdate[] = Array.isArray(existing) ? (existing as TrackingUpdate[]) : [];
  const last = history[history.length - 1];
  if (last && last.status === update.status && last.statusRaw === update.statusRaw && last.description === update.description) return history;
  return [...history, update];
}

/** Thrown when a courier API fails to respond inside `COURIER_HTTP_TIMEOUT_MS`. */
export class CourierTimeoutError extends Error {
  constructor(courier: string, url: string, timeoutMs: number) {
    super(`${courier} API did not respond within ${timeoutMs}ms (${new URL(url).pathname}).`);
    this.name = "CourierTimeoutError";
  }
}

/** Thrown instead of calling out while a courier's breaker is open. */
export class CourierCircuitOpenError extends Error {
  constructor(courier: string, retryInMs: number) {
    super(
      `${courier} API is not responding and has been temporarily taken out of service. ` +
        `Retrying in ${Math.ceil(retryInMs / 1000)}s.`,
    );
    this.name = "CourierCircuitOpenError";
  }
}

type CircuitState = "closed" | "open" | "half_open";

interface Circuit {
  state: CircuitState;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  /** Epoch ms after which an open circuit may admit a probe. */
  openUntil: number;
}

/**
 * Breaker state lives on `globalThis` rather than a module-level `Map` so it
 * survives Next.js's dev-mode module reloading, matching how the Redis
 * connections in lib/queue.ts and lib/rate-limit.ts are cached.
 *
 * This is deliberately in-process, not distributed. On serverless that means
 * each warm instance keeps its own view, so the breaker does NOT protect a
 * courier globally. Its real job is the case that actually hurts: a bulk
 * operation looping over many orders inside ONE invocation. Without it, a
 * 100-order bulk-book against a dead courier costs 100 x 8s of timeouts
 * (~13 minutes, far past any platform limit); with it, the run trips after
 * 5 and fails the remaining 95 instantly with a clear reason.
 */
interface CircuitGlobal {
  __fabbleCourierCircuits?: Map<string, Circuit>;
}

const globalRef = globalThis as unknown as CircuitGlobal;

function circuitFor(courier: string): Circuit {
  if (!globalRef.__fabbleCourierCircuits) {
    globalRef.__fabbleCourierCircuits = new Map();
  }
  let circuit = globalRef.__fabbleCourierCircuits.get(courier);
  if (!circuit) {
    circuit = { state: "closed", consecutiveFailures: 0, consecutiveSuccesses: 0, openUntil: 0 };
    globalRef.__fabbleCourierCircuits.set(courier, circuit);
  }
  return circuit;
}

function recordSuccess(courier: string, circuit: Circuit): void {
  circuit.consecutiveFailures = 0;
  if (circuit.state === "half_open") {
    circuit.consecutiveSuccesses += 1;
    if (circuit.consecutiveSuccesses >= CIRCUIT_SUCCESS_THRESHOLD) {
      circuit.state = "closed";
      circuit.consecutiveSuccesses = 0;
      log("info", "couriers.circuit", "circuit closed — courier recovered", { courier });
    }
    return;
  }
  circuit.consecutiveSuccesses = 0;
}

function recordFailure(courier: string, circuit: Circuit, reason: string): void {
  circuit.consecutiveSuccesses = 0;
  circuit.consecutiveFailures += 1;
  // A failed probe while half-open re-opens immediately: the courier is
  // demonstrably still down, so don't spend another N requests confirming it.
  if (circuit.state === "half_open" || circuit.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    const wasOpen = circuit.state === "open";
    circuit.state = "open";
    circuit.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    if (!wasOpen) {
      log("warn", "couriers.circuit", "circuit opened — failing fast", {
        courier,
        consecutiveFailures: circuit.consecutiveFailures,
        cooldownMs: CIRCUIT_COOLDOWN_MS,
        reason,
      });
    }
  }
}

/**
 * Only failures that mean "this courier is unreachable/broken" should trip
 * the breaker. A 4xx is a problem with *our* request (bad credentials, an
 * invalid city, a duplicate order ref) — it will fail identically on every
 * order, but taking the courier out of service is the wrong remedy and
 * would mask a config error as an outage.
 */
function isOutageStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

/**
 * `fetch` with a hard timeout and a per-courier circuit breaker.
 *
 * Callers pass their courier's name so failures surface as actionable
 * messages ("Leopards API did not respond…") in booking results and audit
 * logs rather than an opaque `AbortError`.
 *
 * An explicit `init.signal` from the caller is respected and left alone;
 * only requests without one get the default timeout applied.
 *
 * @throws {CourierCircuitOpenError} while the breaker is open
 * @throws {CourierTimeoutError} when the request exceeds the timeout
 */
export async function courierFetch(courier: string, url: string, init: RequestInit = {}): Promise<Response> {
  const circuit = circuitFor(courier);

  if (circuit.state === "open") {
    const remaining = circuit.openUntil - Date.now();
    if (remaining > 0) {
      throw new CourierCircuitOpenError(courier, remaining);
    }
    // Cooldown elapsed — admit a single probe.
    circuit.state = "half_open";
    circuit.consecutiveSuccesses = 0;
    log("info", "couriers.circuit", "circuit half-open — probing courier", { courier });
  }

  const signal = init.signal ?? AbortSignal.timeout(COURIER_HTTP_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, { ...init, signal });
  } catch (error) {
    // AbortSignal.timeout() rejects with a TimeoutError DOMException; a
    // caller-supplied aborted signal surfaces as AbortError. Both mean "no
    // response", so both get the clearer message. Anything else here is a
    // network-layer failure (DNS, refused connection) — also an outage.
    const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    recordFailure(courier, circuit, isTimeout ? "timeout" : "network error");
    if (isTimeout) {
      throw new CourierTimeoutError(courier, url, COURIER_HTTP_TIMEOUT_MS);
    }
    throw error;
  }

  if (isOutageStatus(response.status)) {
    recordFailure(courier, circuit, `HTTP ${response.status}`);
  } else {
    recordSuccess(courier, circuit);
  }
  return response;
}

/**
 * Resets all breaker state. Test-only — production code should let the
 * cooldown drive recovery.
 */
export function __resetCourierCircuits(): void {
  globalRef.__fabbleCourierCircuits?.clear();
}
