import { describe, expect, it } from "vitest";
import { loadDashboardPages } from "./dashboard-pagination";

describe("dashboard pagination", () => {
  it("reads all rows when the result spans multiple pages", async () => {
    const source = Array.from({ length: 1001 }, (_, index) => index);
    const result = await loadDashboardPages(async (from, to) => ({
      data: source.slice(from, to + 1), error: null,
    }));
    expect(result.data).toEqual(source);
  });

  it("does not return partial data when a later page fails", async () => {
    const result = await loadDashboardPages(async (from) => from === 0
      ? { data: Array.from({ length: 500 }, (_, index) => index), error: null }
      : { data: null, error: { message: "query failed" } });
    expect(result).toEqual({ data: null, error: { message: "query failed" } });
  });
});
