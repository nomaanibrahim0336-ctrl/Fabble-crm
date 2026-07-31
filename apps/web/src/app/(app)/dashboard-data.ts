import { ORDER_STATUS_LABELS, type OrderStatus } from "@fabble/shared";

import type { DashboardGranularity, DashboardRange } from "./dashboard-range";
import type { DailySeriesPoint, FunnelPoint, SpendRevenuePoint } from "./dashboard-charts";

export interface DateRange {
  /** Inclusive lower bound, ISO timestamp. */
  fromISO: string;
  /** Exclusive upper bound, ISO timestamp. */
  toISO: string;
  /** `from` as `YYYY-MM-DD`, for pre-filling the custom-range inputs. */
  fromDate: string;
  /** `to` as `YYYY-MM-DD`, for pre-filling the custom-range inputs. */
  toDate: string;
  /** Human-readable period shown on analytics cards. */
  label: string;
}

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function pktDateInput(date = new Date()): string {
  return new Date(date.getTime() + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

function dateInputToUtc(date: string): Date {
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() - PKT_OFFSET_MS);
}

function shiftDateInput(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function addMonths(date: string, months: number): string {
  const cursor = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`);
  cursor.setUTCMonth(cursor.getUTCMonth() + months);
  return cursor.toISOString().slice(0, 10);
}

/** Dashboard ranges that bucket trends by calendar month and compare to the prior block of months. */
export function isMonthlyComparisonRange(range: DashboardRange): boolean {
  return range === "last3Months" || range === "last6Months" || range === "last12Months";
}

export function monthlyComparisonMonthCount(range: DashboardRange): number | null {
  if (range === "last3Months") return 3;
  if (range === "last6Months") return 6;
  if (range === "last12Months") return 12;
  return null;
}

function rangeResult(fromDate: string, toDate: string, label: string): DateRange {
  return {
    fromISO: dateInputToUtc(fromDate).toISOString(),
    toISO: dateInputToUtc(shiftDateInput(toDate, 1)).toISOString(),
    fromDate,
    toDate,
    label,
  };
}

/** Inclusive calendar-day span between two `YYYY-MM-DD` dates. */
export function inclusiveDaySpan(fromDate: string, toDate: string): number {
  const fromMs = new Date(`${fromDate}T00:00:00.000Z`).getTime();
  const toMs = new Date(`${toDate}T00:00:00.000Z`).getTime();
  return Math.max(1, Math.round((toMs - fromMs) / DAY_MS) + 1);
}

/**
 * Picks chart bucket size from the selected window.
 * 7 / 30 / 90 day analysis windows always use daily points so the full
 * period shift is visible in one trend card (30 days = 30 points, etc.).
 */
export function resolveTrendGranularity(
  range: DashboardRange,
  fromDate: string,
  toDate: string,
  requested?: DashboardGranularity,
): DashboardGranularity {
  const days = inclusiveDaySpan(fromDate, toDate);
  const auto: DashboardGranularity =
    isMonthlyComparisonRange(range) || range === "ytd"
      ? "month"
      : range === "today" || range === "yesterday" || days <= 1
        ? "hour"
        : days <= 90 || range === "7d" || range === "30d" || range === "90d"
          ? "day"
          : "month";

  if (!requested) return auto;

  // Ignore hourly overrides on multi-day windows — keep day-by-day analysis.
  if (requested === "hour" && days > 2) return auto;
  if (requested === "week" || requested === "month" || requested === "year") {
    if (isMonthlyComparisonRange(range)) return "month";
    // Prefer daily for the primary analysis windows (7/30/90).
    if (range === "7d" || range === "30d" || range === "90d" || days <= 90) return "day";
  }
  return requested === "day" ? "day" : auto;
}

/**
 * Resolves the comparison window shown as "previous" on KPI trends and chart overlays.
 * Monthly compare ranges use the immediately preceding N calendar months.
 */
export function resolvePreviousComparisonRange(range: DashboardRange, current: DateRange): DateRange {
  const monthCount = monthlyComparisonMonthCount(range);
  if (monthCount) {
    const prevEnd = shiftDateInput(current.fromDate, -1);
    const prevStart = addMonths(monthStart(prevEnd), -(monthCount - 1));
    return rangeResult(prevStart, prevEnd, `Prior ${monthCount} months`);
  }

  if (range === "mtd") {
    const currentMonthStart = monthStart(current.toDate);
    const daysElapsed = inclusiveDaySpan(currentMonthStart, current.toDate);
    const priorMonthStart = addMonths(currentMonthStart, -1);
    const priorTo = shiftDateInput(priorMonthStart, daysElapsed - 1);
    return rangeResult(priorMonthStart, priorTo, "Same days prior month");
  }

  if (range === "previousMonth") {
    const priorEnd = shiftDateInput(current.fromDate, -1);
    const priorStart = monthStart(priorEnd);
    return rangeResult(priorStart, priorEnd, "Month before previous");
  }

  const fromMs = new Date(current.fromISO).getTime();
  const toMs = new Date(current.toISO).getTime();
  const spanMs = toMs - fromMs;
  const prevFromISO = new Date(fromMs - spanMs).toISOString();
  const prevToISO = current.fromISO;
  const fromDateMs = new Date(`${current.fromDate}T00:00:00.000Z`).getTime();
  const spanDays = Math.max(1, Math.round(spanMs / DAY_MS));
  const prevToDate = new Date(fromDateMs - DAY_MS).toISOString().slice(0, 10);
  const prevFromDate = new Date(fromDateMs - spanDays * DAY_MS).toISOString().slice(0, 10);
  return {
    fromISO: prevFromISO,
    toISO: prevToISO,
    fromDate: prevFromDate,
    toDate: prevToDate,
    label: "Previous period",
  };
}

/** Resolves range params using Pakistan business days (UTC+05:00, no DST). */
export function resolveDateRange(range: DashboardRange, from?: string, to?: string): DateRange {
  const today = pktDateInput();

  if (range === "custom" && from && to) {
    const safeFrom = from <= to ? from : to;
    const safeTo = from <= to ? to : from;
    return rangeResult(safeFrom, safeTo, `${safeFrom} – ${safeTo}`);
  }

  if (range === "today") {
    return rangeResult(today, today, "Today");
  }

  if (range === "yesterday") {
    const yesterday = shiftDateInput(today, -1);
    return rangeResult(yesterday, yesterday, "Yesterday");
  }
  if (range === "mtd") {
    return rangeResult(monthStart(today), today, "Month to date");
  }
  if (range === "previousMonth") {
    const previousMonthEnd = shiftDateInput(monthStart(today), -1);
    return rangeResult(monthStart(previousMonthEnd), previousMonthEnd, "Previous month");
  }
  if (range === "last3Months") {
    return rangeResult(addMonths(monthStart(today), -2), today, "Last 3 months");
  }
  if (range === "last6Months") {
    return rangeResult(addMonths(monthStart(today), -5), today, "Last 6 months");
  }
  if (range === "last12Months") {
    return rangeResult(addMonths(monthStart(today), -11), today, "Last 12 months");
  }
  if (range === "ytd") {
    return rangeResult(`${today.slice(0, 4)}-01-01`, today, "Year to date");
  }

  const days = range === "90d" ? 90 : range === "30d" ? 30 : 7;
  return rangeResult(shiftDateInput(today, -(days - 1)), today, `Last ${days} days`);
}

/** Collapses an ISO date down to the bucket key for the chosen granularity. */
function bucketKey(date: string, granularity: DashboardGranularity): string {
  const local = date.includes("T")
    ? new Date(new Date(date).getTime() + PKT_OFFSET_MS).toISOString()
    : date;
  if (granularity === "hour") {
    return local.slice(0, 13);
  }
  if (granularity === "year") return local.slice(0, 4);
  if (granularity === "month") return local.slice(0, 7);
  const day = local.slice(0, 10);
  if (granularity === "week") {
    const value = new Date(`${day}T00:00:00.000Z`);
    const daysFromMonday = (value.getUTCDay() + 6) % 7;
    value.setUTCDate(value.getUTCDate() - daysFromMonday);
    return value.toISOString().slice(0, 10);
  }
  return day;
}

function enumerateBuckets(fromDate: string, toDate: string, granularity: DashboardGranularity): string[] {
  if (granularity === "year") {
    const out: string[] = [];
    for (let year = Number(fromDate.slice(0, 4)); year <= Number(toDate.slice(0, 4)); year += 1) out.push(String(year));
    return out;
  }
  if (granularity === "month") {
    const out: string[] = [];
    const cursor = new Date(`${fromDate.slice(0, 7)}-01T00:00:00.000Z`);
    const end = new Date(`${toDate.slice(0, 7)}-01T00:00:00.000Z`);
    while (cursor <= end) {
      out.push(cursor.toISOString().slice(0, 7));
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return out;
  }
  if (granularity === "hour") {
    return Array.from({ length: 24 }, (_, hour) => `${fromDate}T${String(hour).padStart(2, "0")}`);
  }
  const out: string[] = [];
  let cursor = fromDate;
  while (cursor <= toDate) {
    const key = bucketKey(cursor, granularity);
    if (out.at(-1) !== key) out.push(key);
    cursor = shiftDateInput(cursor, 1);
  }
  return out;
}

/** Buckets orders and zero-fills quiet periods so trends stay honest. */
export function buildDailySeries(
  orders: { created_at: string; total: number | null }[],
  granularity: DashboardGranularity = "day",
  range?: Pick<DateRange, "fromDate" | "toDate">,
): DailySeriesPoint[] {
  const byDate = new Map<string, { orders: number; revenue: number }>();
  for (const order of orders) {
    const date = bucketKey(order.created_at, granularity);
    const entry = byDate.get(date) ?? { orders: 0, revenue: 0 };
    entry.orders += 1;
    entry.revenue += order.total ?? 0;
    byDate.set(date, entry);
  }
  if (range) {
    for (const bucket of enumerateBuckets(range.fromDate, range.toDate, granularity)) {
      if (!byDate.has(bucket)) byDate.set(bucket, { orders: 0, revenue: 0 });
    }
  }
  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { orders, revenue }]) => ({ date, orders, revenue }));
}

/** Order status funnel new → confirmed → booked → delivered (spec 6.1). */
const FUNNEL_STATUSES: OrderStatus[] = ["new", "confirming", "confirmed", "packed", "booked", "in_transit", "delivered"];

export function buildFunnel(orders: { status: OrderStatus }[]): FunnelPoint[] {
  const counts = new Map<OrderStatus, number>();
  for (const order of orders) {
    counts.set(order.status, (counts.get(order.status) ?? 0) + 1);
  }
  return FUNNEL_STATUSES.map((status) => ({
    status,
    label: ORDER_STATUS_LABELS[status],
    count: counts.get(status) ?? 0,
  }));
}

/** Order financial slice for sales KPIs (matches accounting P&L fields). */
export interface OrderSalesAmounts {
  status: string;
  subtotal: number | null;
  discount: number | null;
  refund_amount?: number | null;
  channel?: string | null;
}

export interface DeliveredSalesSummary {
  grossSubtotal: number;
  discounts: number;
  refunds: number;
  netRevenue: number;
  orderCount: number;
}

export interface PlacedChannelSalesSummary {
  grossSubtotal: number;
  discounts: number;
  netBeforeRefunds: number;
  orderCount: number;
}

/** Supabase may return a nested `orders` row as an object or a one-element array. */
export function normalizeNestedOrder<T extends { orders: OrderSalesAmounts | OrderSalesAmounts[] | null }>(
  row: T,
): Omit<T, "orders"> & { orders: OrderSalesAmounts | null } {
  const orders = Array.isArray(row.orders) ? (row.orders[0] ?? null) : row.orders;
  return { ...row, orders };
}

const EXCLUDED_PLACED_STATUSES = new Set(["cancelled"]);

/** Net recognizable revenue for one delivered order (returned/refunded => 0). */
export function deliveredOrderNetRevenue(order: OrderSalesAmounts): number {
  if (order.status === "returned" || order.status === "refunded") return 0;
  if (order.status === "cancelled" || order.status === "failed_attempt") return 0;
  const subtotal = order.subtotal ?? 0;
  const discount = order.discount ?? 0;
  const refund = order.refund_amount ?? 0;
  return Math.max(0, subtotal - discount - refund);
}

/**
 * Delivered-parcel sales for a period: gross subtotal, discounts, refunds, and
 * net revenue — only orders that were delivered in the range.
 */
export function summarizeDeliveredSales(
  rows: Array<{ order_id: string; orders: OrderSalesAmounts | null }>,
): DeliveredSalesSummary {
  const seen = new Set<string>();
  let grossSubtotal = 0;
  let discounts = 0;
  let refunds = 0;
  let netRevenue = 0;
  let orderCount = 0;

  for (const row of rows) {
    const order = row.orders;
    if (!order || seen.has(row.order_id)) continue;
    seen.add(row.order_id);
    if (order.status === "cancelled" || order.status === "failed_attempt") continue;

    grossSubtotal += order.subtotal ?? 0;
    discounts += order.discount ?? 0;
    refunds += order.refund_amount ?? 0;
    netRevenue += deliveredOrderNetRevenue(order);
    if (order.status !== "returned" && order.status !== "refunded") {
      orderCount += 1;
    }
  }

  return { grossSubtotal, discounts, refunds, netRevenue, orderCount };
}

/** Shopify-style placed sales by order date (reference — payment may not be received yet). */
export function summarizePlacedChannelSales(
  orders: OrderSalesAmounts[],
  channel: string,
): PlacedChannelSalesSummary {
  let grossSubtotal = 0;
  let discounts = 0;
  let orderCount = 0;

  for (const order of orders) {
    if (order.channel !== channel) continue;
    if (EXCLUDED_PLACED_STATUSES.has(order.status)) continue;
    grossSubtotal += order.subtotal ?? 0;
    discounts += order.discount ?? 0;
    orderCount += 1;
  }

  return {
    grossSubtotal,
    discounts,
    netBeforeRefunds: Math.max(0, grossSubtotal - discounts),
    orderCount,
  };
}

/** Daily ad spend vs delivered net revenue on `delivered_at`. */
export function buildSpendRevenue(
  spend: { date: string; spend: number | null }[],
  delivered: { delivered_at: string; revenue: number | null }[],
  range?: Pick<DateRange, "fromDate" | "toDate">,
  granularity: DashboardGranularity = "day",
): SpendRevenuePoint[] {
  const byDate = new Map<string, { spend: number; revenue: number }>();
  for (const row of spend) {
    const date = bucketKey(`${row.date}T12:00:00.000Z`, granularity);
    const entry = byDate.get(date) ?? { spend: 0, revenue: 0 };
    entry.spend += row.spend ?? 0;
    byDate.set(date, entry);
  }
  for (const row of delivered) {
    if (!row.delivered_at) continue;
    const date = bucketKey(row.delivered_at, granularity);
    const entry = byDate.get(date) ?? { spend: 0, revenue: 0 };
    entry.revenue += row.revenue ?? 0;
    byDate.set(date, entry);
  }
  if (range) {
    for (const date of enumerateBuckets(range.fromDate, range.toDate, granularity)) {
      if (!byDate.has(date)) byDate.set(date, { spend: 0, revenue: 0 });
    }
  }
  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { spend: s, revenue }]) => ({ date, spend: s, revenue }));
}

/** Placed sales by order date for a channel (e.g. Shopify reference KPI sparkline). */
export function buildPlacedChannelSeries(
  orders: Array<OrderSalesAmounts & { created_at: string }>,
  channel: string,
  granularity: DashboardGranularity,
  range: Pick<DateRange, "fromDate" | "toDate">,
): DailySeriesPoint[] {
  const rows = orders
    .filter((o) => o.channel === channel && !EXCLUDED_PLACED_STATUSES.has(o.status))
    .map((o) => ({ created_at: o.created_at, total: o.subtotal ?? 0 }));
  return buildDailySeries(rows, granularity, range);
}

/** Sparkline / chart points for net delivered revenue by delivery date. */
export function buildDeliveredNetRevenueSeries(
  rows: Array<{ order_id: string; delivered_at: string | null; orders: OrderSalesAmounts | null }>,
  granularity: DashboardGranularity,
  range: Pick<DateRange, "fromDate" | "toDate">,
): DailySeriesPoint[] {
  const seen = new Set<string>();
  const points: { created_at: string; total: number | null }[] = [];
  for (const row of rows) {
    if (!row.delivered_at || !row.orders || seen.has(row.order_id)) continue;
    seen.add(row.order_id);
    points.push({
      created_at: row.delivered_at,
      total: deliveredOrderNetRevenue(row.orders),
    });
  }
  return buildDailySeries(points, granularity, range);
}

export function formatCurrency(value: number): string {
  return `Rs ${Math.round(value).toLocaleString("en-PK")}`;
}

export type DashboardInsightType = "critical" | "warning" | "info";

export interface DashboardInsight {
  id: string;
  type: DashboardInsightType;
  message: string;
  action?: { label: string; href: string };
}

/** Auto-generated operational highlights for the insights strip (max 3). */
export function generateInsights(input: {
  revenueChangePct: number | null;
  staleOrderCount: number;
  failedAttemptCount: number;
  unreadConversationCount: number;
  lowStockCount: number;
}): DashboardInsight[] {
  const insights: DashboardInsight[] = [];

  if (input.failedAttemptCount > 0) {
    insights.push({
      id: "failed-deliveries",
      type: "critical",
      message: `${input.failedAttemptCount} order${input.failedAttemptCount === 1 ? "" : "s"} have failed delivery attempts.`,
      action: { label: "Review failed attempts", href: "/courier" },
    });
  }

  if (input.staleOrderCount > 0) {
    insights.push({
      id: "stale-confirmations",
      type: input.staleOrderCount > 10 ? "critical" : "warning",
      message: `${input.staleOrderCount} order${input.staleOrderCount === 1 ? "" : "s"} awaiting confirmation for over 12 hours.`,
      action: { label: "Open pending orders", href: "/orders?status=new" },
    });
  }

  if (input.revenueChangePct !== null && input.revenueChangePct < -15) {
    insights.push({
      id: "revenue-drop",
      type: "warning",
      message: `Revenue is down ${Math.abs(input.revenueChangePct).toFixed(0)}% vs last period. Review marketing spend.`,
      action: { label: "Review ads", href: "/ads" },
    });
  }

  if (input.unreadConversationCount > 0) {
    insights.push({
      id: "unread-inbox",
      type: "info",
      message: `${input.unreadConversationCount} unread conversation${input.unreadConversationCount === 1 ? "" : "s"} need replies.`,
      action: { label: "Open inbox", href: "/inbox" },
    });
  }

  if (input.lowStockCount > 0) {
    insights.push({
      id: "low-stock",
      type: "info",
      message: `${input.lowStockCount} variant${input.lowStockCount === 1 ? "" : "s"} are running low on stock.`,
      action: { label: "Check inventory", href: "/inventory" },
    });
  }

  const priority: Record<DashboardInsightType, number> = { critical: 0, warning: 1, info: 2 };
  return insights.sort((a, b) => priority[a.type] - priority[b.type]).slice(0, 3);
}
