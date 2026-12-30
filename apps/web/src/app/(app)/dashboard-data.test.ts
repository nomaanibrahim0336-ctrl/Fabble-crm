import { describe, expect, it, vi } from "vitest";

import {
  buildDailySeries,
  buildFunnel,
  buildSpendRevenue,
  deliveredOrderNetRevenue,
  generateInsights,
  normalizeNestedOrder,
  resolveDateRange,
  resolvePreviousComparisonRange,
  resolveTrendGranularity,
  summarizeDeliveredSales,
  summarizePlacedChannelSales,
} from "./dashboard-data";

describe("resolveDateRange", () => {
  it("returns exactly seven Pakistan business days for 7d", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-27T12:00:00.000Z"));
    const range = resolveDateRange("7d");
    expect(range.fromDate).toBe("2026-07-21");
    expect(range.toDate).toBe("2026-07-27");
    expect(range.fromISO).toBe("2026-07-20T19:00:00.000Z");
    expect(range.toISO).toBe("2026-07-27T19:00:00.000Z");
    vi.useRealTimers();
  });

  it("returns six calendar months for last6Months", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-27T12:00:00.000Z"));
    const range = resolveDateRange("last6Months");
    expect(range.fromDate).toBe("2026-02-01");
    expect(range.toDate).toBe("2026-07-27");
    expect(range.label).toBe("Last 6 months");
    vi.useRealTimers();
  });

  it("normalizes a reversed custom range", () => {
    const range = resolveDateRange("custom", "2026-07-20", "2026-07-10");
    expect(range.fromDate).toBe("2026-07-10");
    expect(range.toDate).toBe("2026-07-20");
  });
});

describe("resolveTrendGranularity", () => {
  it("uses daily points for 7, 30 and 90 day analysis windows", () => {
    expect(resolveTrendGranularity("7d", "2026-07-21", "2026-07-27")).toBe("day");
    expect(resolveTrendGranularity("30d", "2026-06-28", "2026-07-27")).toBe("day");
    expect(resolveTrendGranularity("90d", "2026-04-29", "2026-07-27")).toBe("day");
  });

  it("rejects hourly overrides on long ranges in favor of daily", () => {
    expect(resolveTrendGranularity("90d", "2026-04-29", "2026-07-27", "hour")).toBe("day");
  });

  it("uses monthly buckets for monthly comparison ranges", () => {
    expect(resolveTrendGranularity("last6Months", "2026-02-01", "2026-07-27")).toBe("month");
  });
});

describe("resolvePreviousComparisonRange", () => {
  it("returns the prior six months for a six-month compare window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-27T12:00:00.000Z"));
    const current = resolveDateRange("last6Months");
    const previous = resolvePreviousComparisonRange("last6Months", current);
    expect(previous.fromDate).toBe("2025-08-01");
    expect(previous.toDate).toBe("2026-01-31");
    expect(previous.label).toBe("Prior 6 months");
    vi.useRealTimers();
  });
});

describe("dashboard series", () => {
  it("includes every courier and terminal order status in the distribution", () => {
    const result = buildFunnel([
      { status: "out_for_delivery" }, { status: "failed_attempt" },
      { status: "returned" }, { status: "delivered" },
    ]);
    expect(result.filter((row) => row.count > 0).map((row) => row.status)).toEqual([
      "out_for_delivery", "delivered", "failed_attempt", "returned",
    ]);
    expect(result.reduce((total, row) => total + row.count, 0)).toBe(4);
  });
  it("zero-fills quiet dates", () => {
    const series = buildDailySeries(
      [{ created_at: "2026-07-21T08:00:00.000Z", total: 1200 }],
      "day",
      { fromDate: "2026-07-20", toDate: "2026-07-22" },
    );
    expect(series).toEqual([
      { date: "2026-07-20", orders: 0, revenue: 0 },
      { date: "2026-07-21", orders: 1, revenue: 1200 },
      { date: "2026-07-22", orders: 0, revenue: 0 },
    ]);
  });

  it("buckets timestamps after midnight Pakistan time into the local date", () => {
    const series = buildDailySeries([{ created_at: "2026-07-20T20:30:00.000Z", total: 500 }]);
    expect(series[0]?.date).toBe("2026-07-21");
  });

  it("zero-fills spend and delivered revenue independently", () => {
    const series = buildSpendRevenue(
      [{ date: "2026-07-20", spend: 100 }],
      [{ delivered_at: "2026-07-21T10:00:00.000Z", revenue: 900 }],
      { fromDate: "2026-07-20", toDate: "2026-07-22" },
    );
    expect(series).toEqual([
      { date: "2026-07-20", spend: 100, revenue: 0 },
      { date: "2026-07-21", spend: 0, revenue: 900 },
      { date: "2026-07-22", spend: 0, revenue: 0 },
    ]);
  });
});

describe("delivered sales KPIs", () => {
  it("sums net revenue and discounts only for delivered cohort rows", () => {
    const summary = summarizeDeliveredSales([
      {
        order_id: "a",
        orders: { status: "delivered", subtotal: 1000, discount: 100, refund_amount: 0 },
      },
      {
        order_id: "b",
        orders: { status: "returned", subtotal: 500, discount: 50, refund_amount: 500 },
      },
    ]);
    expect(summary).toEqual({
      grossSubtotal: 1500,
      discounts: 150,
      refunds: 500,
      netRevenue: 900,
      orderCount: 1,
    });
  });

  it("dedupes multiple shipment rows for the same order", () => {
    const order = { status: "delivered", subtotal: 800, discount: 80, refund_amount: 0 };
    const summary = summarizeDeliveredSales([
      { order_id: "x", orders: order },
      { order_id: "x", orders: order },
    ]);
    expect(summary.netRevenue).toBe(720);
    expect(summary.orderCount).toBe(1);
  });

  it("treats returned and refunded orders as zero net revenue", () => {
    expect(
      deliveredOrderNetRevenue({
        status: "returned",
        subtotal: 1000,
        discount: 0,
        refund_amount: 0,
      }),
    ).toBe(0);
    expect(
      deliveredOrderNetRevenue({
        status: "delivered",
        subtotal: 1000,
        discount: 100,
        refund_amount: 200,
      }),
    ).toBe(700);
  });
});

describe("normalizeNestedOrder", () => {
  const order = { status: "delivered", subtotal: 100, discount: 0, refund_amount: 0 };

  it("unwraps a one-element array embed into an object", () => {
    expect(normalizeNestedOrder({ order_id: "a", orders: [order] }).orders).toEqual(order);
  });

  it("passes an object embed through and preserves sibling fields", () => {
    const row = normalizeNestedOrder({ order_id: "a", delivered_at: "2026-07-21", orders: order });
    expect(row).toEqual({ order_id: "a", delivered_at: "2026-07-21", orders: order });
  });

  it("maps an empty array and null embeds to null", () => {
    expect(normalizeNestedOrder({ order_id: "a", orders: [] }).orders).toBeNull();
    expect(normalizeNestedOrder({ order_id: "a", orders: null }).orders).toBeNull();
  });
});

describe("placed channel sales KPIs", () => {
  it("filters Shopify placed orders by channel and excludes cancelled", () => {
    const summary = summarizePlacedChannelSales(
      [
        { status: "confirmed", subtotal: 2000, discount: 200, channel: "shopify" },
        { status: "cancelled", subtotal: 500, discount: 0, channel: "shopify" },
        { status: "confirmed", subtotal: 300, discount: 0, channel: "manual" },
      ],
      "shopify",
    );
    expect(summary).toEqual({
      grossSubtotal: 2000,
      discounts: 200,
      netBeforeRefunds: 1800,
      orderCount: 1,
    });
  });
});

describe("generateInsights", () => {
  it("prioritizes critical insights and caps at three", () => {
    const insights = generateInsights({
      revenueChangePct: -20,
      staleOrderCount: 12,
      failedAttemptCount: 2,
      unreadConversationCount: 4,
      lowStockCount: 3,
    });
    expect(insights).toHaveLength(3);
    expect(insights[0]?.id).toBe("failed-deliveries");
    expect(insights.map((item) => item.type)).toEqual(["critical", "critical", "warning"]);
  });
});
