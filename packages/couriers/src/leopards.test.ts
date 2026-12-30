import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LeopardsClient } from "./leopards";
import { __resetCourierCircuits } from "./http";

// Courier calls run through a shared circuit breaker whose failure count
// persists across calls. Several tests below deliberately return 5xx
// responses; without an explicit reset those failures accumulate and a
// later test would trip the breaker and fail for an unrelated reason.
beforeEach(() => __resetCourierCircuits());

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function htmlResponse(title: string, status = 504): Response {
  return new Response(`<html><head><title>${title}</title></head><body>gateway error</body></html>`, { status });
}

describe("LeopardsClient.getCities", () => {
  afterEach(() => vi.restoreAllMocks());

  it("parses city_list, including numeric-string status '0' as a real failure (not falsy-string success)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ status: "0", error: "Invalid credentials" })));
    const client = new LeopardsClient("key", "pass");
    await expect(client.getCities()).rejects.toThrow("Invalid credentials");
  });

  it("maps shipment_type/allow_as_origin/allow_as_destination per city, coercing mixed bool/string/number shapes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 1,
          city_list: [
            { id: 5, name: "Karachi", shipment_type: [1, "2"], allow_as_origin: true, allow_as_destination: "true" },
            { id: 9, name: "Lahore", shipment_type: [], allow_as_origin: 0, allow_as_destination: 1 },
          ],
        }),
      ),
    );
    const client = new LeopardsClient("key", "pass");
    const cities = await client.getCities();
    expect(cities).toEqual([
      { id: "5", name: "Karachi", shipmentTypes: ["1", "2"], allowAsOrigin: true, allowAsDestination: true },
      { id: "9", name: "Lahore", shipmentTypes: [], allowAsOrigin: false, allowAsDestination: true },
    ]);
  });
});

describe("Leopards tracking status", () => {
  afterEach(() => vi.restoreAllMocks());

  it("recognizes short delivery codes from the bulk status API", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ status: 1, packet_list: [
      { tracking_number: "KI1", booked_packet_status: "DV" },
      { tracking_number: "KI2", booked_packet_status: "new courier status" },
    ] })));
    const result = await new LeopardsClient("key", "pass").getLastStatusByDateRange("2026-01-01", "2026-01-02");
    expect(result[0]).toMatchObject({ status: "delivered", statusKnown: true });
    expect(result[1]).toMatchObject({ statusRaw: "new courier status", statusKnown: false });
  });

  it("uses the packet's current status when history is newest first", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ status: 1, packet_list: [{
      track_number: "KI1", booked_packet_status: "Delivered", history: [
        { status: "Delivered", date: "2026-01-02" }, { status: "In Transit", date: "2026-01-01" },
      ],
    }] })));
    const events = await new LeopardsClient("key", "pass").track("KI1");
    expect(events.at(-1)).toMatchObject({ status: "delivered", statusKnown: true, statusRaw: "Delivered" });
  });
});

describe("LeopardsClient.findDestinationCity", () => {
  afterEach(() => vi.restoreAllMocks());

  const cityList = {
    status: 1,
    city_list: [
      { id: 1, name: "Karachi", shipment_type: ["1"], allow_as_destination: true },
      { id: 2, name: "Karachi Cantt", shipment_type: ["2"], allow_as_destination: false },
      { id: 3, name: "Lahore", shipment_type: ["3"], allow_as_destination: true },
    ],
  };

  it("prefers an exact, allow_as_destination match over a partial one", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(cityList)));
    const client = new LeopardsClient("key", "pass");
    const match = await client.findDestinationCity("karachi");
    expect(match?.id).toBe("1");
    expect(match?.shipmentTypes).toEqual(["1"]);
  });

  it("falls back to the unfiltered list when no allow_as_destination city matches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 1,
          city_list: [{ id: 2, name: "Karachi Cantt", shipment_type: ["2"], allow_as_destination: false }],
        }),
      ),
    );
    const client = new LeopardsClient("key", "pass");
    const match = await client.findDestinationCity("Karachi Cantt");
    expect(match?.id).toBe("2");
  });

  it("returns null when nothing matches at all", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(cityList)));
    const client = new LeopardsClient("key", "pass");
    expect(await client.findDestinationCity("Quetta")).toBeNull();
  });
});

describe("LeopardsClient.bookShipment", () => {
  afterEach(() => vi.restoreAllMocks());

  const input = {
    consigneeName: "Test Consignee",
    consigneePhone: "03001234567",
    consigneeAddress: "123 Test St",
    destinationCityId: "5",
    codAmount: 1500,
    weightGrams: 500,
    pieces: 1,
    orderRef: "HUB-1001",
  };

  it("reads track_number/slip_link from the TOP LEVEL (the real, confirmed response shape)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ status: 1, error: 0, track_number: "KI7539184698", slip_link: "https://example.com/slip.pdf" }),
      ),
    );
    const client = new LeopardsClient("key", "pass");
    const result = await client.bookShipment(input);
    expect(result).toEqual({ cnNumber: "KI7539184698", labelUrl: "https://example.com/slip.pdf" });
  });

  it("falls back to packet_list[0] when the top-level fields are absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ status: 1, packet_list: [{ track_number: "KI999", slip_link: "https://example.com/x.pdf" }] }),
      ),
    );
    const client = new LeopardsClient("key", "pass");
    const result = await client.bookShipment(input);
    expect(result).toEqual({ cnNumber: "KI999", labelUrl: "https://example.com/x.pdf" });
  });

  it("throws the raw response when status:1 but no track_number is present anywhere", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ status: 1 })));
    const client = new LeopardsClient("key", "pass");
    await expect(client.bookShipment(input)).rejects.toThrow(/did not include a tracking number/);
  });

  it("throws the Leopards error string on status:0", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ status: 0, error: "Invalid Shipment Type" })));
    const client = new LeopardsClient("key", "pass");
    await expect(client.bookShipment(input)).rejects.toThrow("Invalid Shipment Type");
  });

  it("only includes shipment_type in the request when explicitly provided", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ status: 1, track_number: "KI1" })));
    vi.stubGlobal("fetch", fetchMock);
    const client = new LeopardsClient("key", "pass");
    await client.bookShipment(input);
    const sentBody = fetchMock.mock.calls[0]?.[1]?.body as string;
    expect(sentBody).not.toContain("shipment_type");

    await client.bookShipment({ ...input, shipmentType: "2" });
    const secondBody = fetchMock.mock.calls[1]?.[1]?.body as string;
    expect(secondBody).toContain("shipment_type=2");
  });
});

describe("LeopardsClient retry + error parsing", () => {
  afterEach(() => vi.restoreAllMocks());

  it("retries once after a 504 and succeeds on the second attempt", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(htmlResponse("504 Gateway Time-out"))
      .mockResolvedValueOnce(jsonResponse({ status: 1, city_list: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new LeopardsClient("key", "pass");
    const promise = client.getCities();
    await vi.advanceTimersByTimeAsync(800);
    const result = await promise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual([]);
    vi.useRealTimers();
  });

  it("does not retry a non-retryable 4xx status", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new LeopardsClient("key", "pass");
    await expect(client.getCities()).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("extracts the <title> from an HTML gateway error page instead of dumping raw markup", async () => {
    const fetchMock = vi.fn().mockResolvedValue(htmlResponse("504 Gateway Time-out"));
    vi.stubGlobal("fetch", fetchMock);
    const client = new LeopardsClient("key", "pass");
    await expect(client.getCities()).rejects.toThrow(/504 Gateway Time-out/);
    // Never leaks raw HTML tags into the error message.
    await client.getCities().catch((err: Error) => {
      expect(err.message).not.toContain("<html>");
    });
  });
});
