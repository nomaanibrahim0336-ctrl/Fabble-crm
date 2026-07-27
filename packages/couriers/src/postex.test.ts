import { describe, expect, it } from "vitest";

import { buildPostExLoadSheetPickupAddressCandidates, formatPhoneForPostEx } from "./postex";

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
