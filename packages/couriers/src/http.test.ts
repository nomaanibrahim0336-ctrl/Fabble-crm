import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CIRCUIT_COOLDOWN_MS,
  CIRCUIT_FAILURE_THRESHOLD,
  COURIER_HTTP_TIMEOUT_MS,
  CourierCircuitOpenError,
  CourierTimeoutError,
  __resetCourierCircuits,
  courierFetch,
} from "./http";

const URL_A = "https://api.example.test/v1/book";

function ok(): Response {
  return new Response("{}", { status: 200 });
}
function serverError(status = 503): Response {
  return new Response("upstream down", { status });
}

beforeEach(() => __resetCourierCircuits());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("courierFetch timeout", () => {
  it("passes through a successful response untouched", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok()));
    const response = await courierFetch("Leopards", URL_A);
    expect(response.status).toBe(200);
  });

  it("applies a default AbortSignal when the caller supplies none", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok());
    vi.stubGlobal("fetch", fetchMock);
    await courierFetch("Leopards", URL_A);
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("respects a caller-supplied signal instead of overriding it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok());
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    await courierFetch("Leopards", URL_A, { signal: controller.signal });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.signal).toBe(controller.signal);
  });

  it("converts an abort into a named CourierTimeoutError mentioning the courier", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "TimeoutError" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));

    await expect(courierFetch("PostEx", URL_A)).rejects.toThrow(CourierTimeoutError);
    await expect(courierFetch("PostEx", URL_A)).rejects.toThrow(/PostEx API did not respond/);
  });

  it("names the timeout budget in the error so it is actionable", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));
    await expect(courierFetch("TCS", URL_A)).rejects.toThrow(new RegExp(String(COURIER_HTTP_TIMEOUT_MS)));
  });

  it("rethrows a non-abort error unchanged", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    await expect(courierFetch("Trax", URL_A)).rejects.toThrow("ECONNREFUSED");
  });
});

describe("courierFetch circuit breaker", () => {
  it("stays closed while the courier is healthy", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok());
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD * 3; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD * 3);
  });

  it("opens after the failure threshold and then fails fast without calling out", async () => {
    const fetchMock = vi.fn().mockResolvedValue(serverError());
    vi.stubGlobal("fetch", fetchMock);

    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD);

    // The next call must be rejected locally — no further network traffic.
    await expect(courierFetch("Leopards", URL_A)).rejects.toThrow(CourierCircuitOpenError);
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD);
  });

  it("this is the bulk-booking win: 100 orders cost 5 calls, not 100", async () => {
    const fetchMock = vi.fn().mockResolvedValue(serverError());
    vi.stubGlobal("fetch", fetchMock);

    let failedFast = 0;
    for (let i = 0; i < 100; i += 1) {
      try {
        await courierFetch("Leopards", URL_A);
      } catch (error) {
        if (error instanceof CourierCircuitOpenError) failedFast += 1;
      }
    }
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD);
    expect(failedFast).toBe(100 - CIRCUIT_FAILURE_THRESHOLD);
  });

  it("keeps each courier's breaker independent", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(serverError()));
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    await expect(courierFetch("Leopards", URL_A)).rejects.toThrow(CourierCircuitOpenError);

    // PostEx never failed, so its breaker must still be closed.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok()));
    await expect(courierFetch("PostEx", URL_A)).resolves.toHaveProperty("status", 200);
  });

  it("does NOT trip on 4xx — a bad request is our bug, not a courier outage", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("bad city", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD * 2; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD * 2);
  });

  it("treats 429 as an outage signal (rate limited means back off)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("slow down", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    await expect(courierFetch("Leopards", URL_A)).rejects.toThrow(CourierCircuitOpenError);
  });

  it("a run of successes resets the failure count before the threshold", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(serverError())
      .mockResolvedValueOnce(serverError())
      .mockResolvedValueOnce(serverError())
      .mockResolvedValueOnce(serverError())
      .mockResolvedValueOnce(ok()) // resets the streak at 4/5
      .mockResolvedValue(serverError());
    vi.stubGlobal("fetch", fetchMock);

    for (let i = 0; i < 8; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    // Without the reset the breaker would have opened; all 8 reached fetch.
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("half-opens after the cooldown and closes again once the courier recovers", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(serverError());
    vi.stubGlobal("fetch", fetchMock);

    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    await expect(courierFetch("Leopards", URL_A)).rejects.toThrow(CourierCircuitOpenError);

    vi.advanceTimersByTime(CIRCUIT_COOLDOWN_MS + 1);

    // Courier is healthy again: the probe succeeds, and a second success
    // fully closes the breaker.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok()));
    await expect(courierFetch("Leopards", URL_A)).resolves.toHaveProperty("status", 200);
    await expect(courierFetch("Leopards", URL_A)).resolves.toHaveProperty("status", 200);
    await expect(courierFetch("Leopards", URL_A)).resolves.toHaveProperty("status", 200);
  });

  it("re-opens immediately when the half-open probe also fails", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(serverError());
    vi.stubGlobal("fetch", fetchMock);

    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    vi.advanceTimersByTime(CIRCUIT_COOLDOWN_MS + 1);

    const callsBeforeProbe = fetchMock.mock.calls.length;
    await courierFetch("Leopards", URL_A); // the probe — still failing
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeProbe + 1);

    // One failed probe is enough; don't spend another N requests confirming.
    await expect(courierFetch("Leopards", URL_A)).rejects.toThrow(CourierCircuitOpenError);
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeProbe + 1);
  });

  it("tells the caller how long until the next retry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(serverError()));
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      await courierFetch("Leopards", URL_A);
    }
    await expect(courierFetch("Leopards", URL_A)).rejects.toThrow(/Retrying in \d+s/);
  });
});
