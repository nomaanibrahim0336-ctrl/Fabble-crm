import { describe, expect, it } from "vitest";

import { formatPhoneForPostEx } from "./postex";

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
