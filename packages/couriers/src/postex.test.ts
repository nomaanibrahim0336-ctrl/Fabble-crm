import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildPostExLoadSheetPickupAddressCandidates,
  formatPhoneForPostEx,
  parsePostExOrderListEntries,
  PostExClient,
} from "./postex";

describe("buildPostExLoadSheetPickupAddressCandidates", () => {
  it("prefers merchant address label before code", () => {
    expect(
      buildPostExLoadSheetPickupAddressCandidates({
        addressCode: "001",
        cityName: "Karachi",
        address: "Main Warehouse",
        contactPersonName: "",
        phone1: "",
        phone2: "",
      }),
    ).toEqual(["Main Warehouse", "Main Warehouse, Karachi", "001"]);
  });

  it("falls back to code when address is empty", () => {
    expect(
      buildPostExLoadSheetPickupAddressCandidates({
        addressCode: "001",
        cityName: "Karachi",
        address: "",
        contactPersonName: "",
        phone1: "",
        phone2: "",
      }),
    ).toEqual(["001"]);
  });
});

describe("PostEx tracking", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts a numeric success code and maps the delivered tracking event", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ statusCode: 200, dist: {
      transactionStatusHistory: [{ transactionStatusMessage: "Delivered", transactionStatusMessageCode: "0005" }],
    } }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const events = await new PostExClient("token").track("CN1");
    expect(events[0]).toMatchObject({ status: "delivered", statusKnown: true, statusRaw: "Delivered" });
  });

  it("uses the current transaction status when the history ends with an older event", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ statusCode: "200", dist: {
      transactionStatus: "Delivered",
      transactionStatusHistory: [
        { transactionStatusMessage: "Delivered", transactionStatusMessageCode: "0005" },
        { transactionStatusMessage: "Package on Root", transactionStatusMessageCode: "0004" },
      ],
    } }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const events = await new PostExClient("token").track("CN1");
    expect(events.at(-1)).toMatchObject({ status: "delivered", statusKnown: true, statusRaw: "Delivered" });
  });
});

describe("parsePostExOrderListEntries", () => {
  it("reads trackingResponse under dist", () => {
    const rows = parsePostExOrderListEntries({
      dist: [
        {
          trackingResponse: {
            trackingNumber: "CN-1",
            orderRefNumber: "HUB-1001",
            transactionStatus: "Delivered",
            orderDeliveryDate: "2026-07-01",
          },
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.trackingNumber).toBe("CN-1");
    expect(rows[0]?.status).toBe("delivered");
  });

  it("merges data[] the same as dist[]", () => {
    const rows = parsePostExOrderListEntries({
      data: [{ trackingNumber: "TN2", transactionStatus: "Booked", orderRefNumber: "1002" }],
    });
    expect(rows[0]?.trackingNumber).toBe("TN2");
    expect(rows[0]?.status).toBe("booked");
  });

  it("marks unknown statuses for review instead of trusting the in-transit fallback", () => {
    const [row] = parsePostExOrderListEntries({ data: [{ trackingNumber: "TN3", transactionStatus: "New courier wording" }] });
    expect(row?.statusRaw).toBe("New courier wording");
    expect(row?.statusKnown).toBe(false);
  });
});

describe("formatPhoneForPostEx", () => {
  it("converts standard E.164 +923… to 03…", () => {
    expect(formatPhoneForPostEx("+923110106698")).toBe("03110106698");
  });

  it("fixes Shopify-style +9203… (92 plus local leading zero)", () => {
    expect(formatPhoneForPostEx("+9203110106698")).toBe("03110106698");
  });

  it("accepts already-local 03… numbers", () => {
    expect(formatPhoneForPostEx("03110106698")).toBe("03110106698");
  });

  it("normalizes digit-only 923… without plus", () => {
    expect(formatPhoneForPostEx("923110106698")).toBe("03110106698");
  });
});
