import { describe, expect, it } from "vitest";

import {
  buildPostExLoadSheetPickupAddressCandidates,
  formatPhoneForPostEx,
  parsePostExOrderListEntries,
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
