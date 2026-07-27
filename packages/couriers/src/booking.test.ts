import { describe, expect, it, vi, beforeEach } from "vitest";

const getConnectedLeopardsClient = vi.fn();
const getConnectedPostExClient = vi.fn();
const getConnectedTCSClient = vi.fn();
const getConnectedTraxClient = vi.fn();

vi.mock("./leopards", () => ({ getConnectedLeopardsClient: (...a: unknown[]) => getConnectedLeopardsClient(...a) }));
vi.mock("./postex", () => ({ getConnectedPostExClient: (...a: unknown[]) => getConnectedPostExClient(...a) }));
vi.mock("./tcs", () => ({ getConnectedTCSClient: (...a: unknown[]) => getConnectedTCSClient(...a) }));
vi.mock("./trax", () => ({ getConnectedTraxClient: (...a: unknown[]) => getConnectedTraxClient(...a) }));

const { bookCourierShipment, CourierUnavailableError, UnknownCityError } = await import("./index");

const baseInput = {
  consigneeName: "Test",
  consigneePhone: "03001234567",
  consigneeAddress: "Addr",
  shippingCity: "Karachi",
  codAmount: 1000,
  weightGrams: 500,
  pieces: 1,
  orderRef: "HUB-1001",
};

describe("bookCourierShipment", () => {
  beforeEach(() => {
    getConnectedLeopardsClient.mockReset();
    getConnectedPostExClient.mockReset();
    getConnectedTCSClient.mockReset();
    getConnectedTraxClient.mockReset();
  });

  it("throws CourierUnavailableError when the requested courier isn't connected (postex)", async () => {
    getConnectedPostExClient.mockResolvedValue(null);
    await expect(bookCourierShipment({} as never, "postex", baseInput)).rejects.toThrow(CourierUnavailableError);
  });

  it("throws CourierUnavailableError when Leopards isn't connected", async () => {
    getConnectedLeopardsClient.mockResolvedValue(null);
    await expect(bookCourierShipment({} as never, "leopards", baseInput)).rejects.toThrow(CourierUnavailableError);
  });

  it("throws UnknownCityError when Leopards has no fuzzy match for the shipping city", async () => {
    getConnectedLeopardsClient.mockResolvedValue({
      findDestinationCity: vi.fn().mockResolvedValue(null),
    });
    await expect(bookCourierShipment({} as never, "leopards", baseInput)).rejects.toThrow(UnknownCityError);
  });

  it("resolves the city AND its shipment type together via findDestinationCity, then books with both", async () => {
    const bookShipment = vi.fn().mockResolvedValue({ cnNumber: "KI1", labelUrl: null });
    getConnectedLeopardsClient.mockResolvedValue({
      findDestinationCity: vi.fn().mockResolvedValue({ id: "5", name: "Karachi", shipmentTypes: ["2"] }),
      bookShipment,
    });
    const result = await bookCourierShipment({} as never, "leopards", baseInput);
    expect(result).toEqual({ cnNumber: "KI1", labelUrl: null });
    expect(bookShipment).toHaveBeenCalledWith(expect.objectContaining({ destinationCityId: "5", shipmentType: "2" }));
  });

  it("when destinationCityId is already given, looks up that city's own shipmentTypes via getCities (not findDestinationCity)", async () => {
    const findDestinationCity = vi.fn();
    const bookShipment = vi.fn().mockResolvedValue({ cnNumber: "KI2", labelUrl: null });
    getConnectedLeopardsClient.mockResolvedValue({
      getCities: vi.fn().mockResolvedValue([{ id: "9", name: "Lahore", shipmentTypes: ["7"] }]),
      findDestinationCity,
      bookShipment,
    });
    await bookCourierShipment({} as never, "leopards", { ...baseInput, destinationCityId: "9" });
    expect(findDestinationCity).not.toHaveBeenCalled();
    expect(bookShipment).toHaveBeenCalledWith(expect.objectContaining({ destinationCityId: "9", shipmentType: "7" }));
  });

  it("PostEx: validates the shipping city against its own operational-city list before booking", async () => {
    const bookShipment = vi.fn().mockResolvedValue({ cnNumber: "PX1", labelUrl: null });
    getConnectedPostExClient.mockResolvedValue({
      findOperationalCity: vi.fn().mockResolvedValue(null),
      bookShipment,
    });
    await expect(bookCourierShipment({} as never, "postex", baseInput)).rejects.toThrow(UnknownCityError);
    expect(bookShipment).not.toHaveBeenCalled();
  });

  it("PostEx: uses postexCityName when provided instead of fuzzy-matching shippingCity", async () => {
    const bookShipment = vi.fn().mockResolvedValue({ cnNumber: "PX2", labelUrl: null });
    getConnectedPostExClient.mockResolvedValue({
      getOperationalCities: vi.fn().mockResolvedValue([{ name: "Lahore", isDeliveryCity: true, isPickupCity: false }]),
      findOperationalCity: vi.fn(),
      bookShipment,
    });
    await bookCourierShipment({} as never, "postex", { ...baseInput, postexCityName: "Lahore" });
    expect(bookShipment).toHaveBeenCalledWith(expect.objectContaining({ cityName: "Lahore" }));
  });
});
