import { describe, expect, it, vi } from "vitest";

import { applyCustomerFilters, applyOrderFilters, escapeIlike } from "./query-filters";

describe("escapeIlike", () => {
  it("strips % so a caller can't widen the ILIKE match into an unintended wildcard", () => {
    expect(escapeIlike("100%off")).toBe("100off");
  });

  it("strips , so a caller can't append a sibling predicate inside or=(...)", () => {
    expect(escapeIlike("x,status.eq.delivered")).toBe("xstatus.eq.delivered");
  });

  it("strips ) and ( so a caller can't close the or-group early or reopen it", () => {
    // Regression: a search term ending in ")" previously closed the or=(...)
    // group early, and the remainder of the term was parsed as PostgREST
    // filter syntax instead of a literal search character -- a 400 grammar
    // error on ordinary input, not just adversarial input.
    expect(escapeIlike("Karachi)")).toBe("Karachi");
    expect(escapeIlike("(Karachi")).toBe("Karachi");
    expect(escapeIlike("a)or(b")).toBe("aorb");
  });

  it("leaves ordinary search text untouched", () => {
    expect(escapeIlike("Ali Khan")).toBe("Ali Khan");
    expect(escapeIlike("+92 300 1234567")).toBe("+92 300 1234567");
  });
});

/** Minimal fluent-builder double that records the raw string passed to .or(). */
function builder() {
  const calls: { eq: [string, unknown][]; gte: [string, unknown][]; or: string[] } = { eq: [], gte: [], or: [] };
  const self = {
    eq: vi.fn((c: string, v: unknown) => {
      calls.eq.push([c, v]);
      return self;
    }),
    gte: vi.fn((c: string, v: unknown) => {
      calls.gte.push([c, v]);
      return self;
    }),
    or: vi.fn((f: string) => {
      calls.or.push(f);
      return self;
    }),
  };
  return { self, calls };
}

describe("applyOrderFilters", () => {
  it("escapes the q term before it reaches the or() filter string", () => {
    const { self, calls } = builder();
    applyOrderFilters(self, { q: "Karachi)" });
    expect(calls.or[0]).not.toContain(")");
    expect(calls.or[0]).toContain("Karachi");
  });
});

describe("applyCustomerFilters", () => {
  it("escapes the q term before it reaches the or() filter string", () => {
    const { self, calls } = builder();
    applyCustomerFilters(self, { q: "a)or(b" });
    expect(calls.or[0]).not.toMatch(/[()]/);
  });
});
