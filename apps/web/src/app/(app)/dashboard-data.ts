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
}

function toDateInput(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Resolves the dashboard's date-range query params into ISO bounds (spec 6.1). */
export function resolveDateRange(range: DashboardRange, from?: string, to?: string): DateRange {
  const now = new Date();

  if (range === "custom" && from && to) {
    const fromDate = new Date(`${from}T00:00:00.000Z`);
    const toDate = new Date(`${to}T00:00:00.000Z`);
    toDate.setUTCDate(toDate.getUTCDate() + 1);
    return { fromISO: fromDate.toISOString(), toISO: toDate.toISOString(), fromDate: from, toDate: to };
  }

  if (range === "today") {
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { fromISO: start.toISOString(), toISO: end.toISOString(), fromDate: toDateInput(start), toDate: toDateInput(now) };
  }

  const days = range === "30d" ? 30 : 7;
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - days);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setUTCDate(end.getUTCDate() + 1);
  end.setUTCHours(0, 0, 0, 0);
  return { fromISO: start.toISOString(), toISO: end.toISOString(), fromDate: toDateInput(start), toDate: toDateInput(now) };
}

/** Collapses an ISO date down to the bucket key for the chosen granularity. */
function bucketKey(date: string, granularity: DashboardGranularity): string {
  if (granularity === "year") return date.slice(0, 4);
  if (granularity === "month") return date.slice(0, 7);
  return date;
}

/** Buckets orders by creation date for the Orders/Revenue trend charts (spec 6.1). */
export function buildDailySeries(
  orders: { created_at: string; total: number | null }[],
  granularity: DashboardGranularity = "day",
): DailySeriesPoint[] {
  const byDate = new Map<string, { orders: number; revenue: number }>();
  for (const order of orders) {
    const date = bucketKey(order.created_at.slice(0, 10), granularity);
    const entry = byDate.get(date) ?? { orders: 0, revenue: 0 };
    entry.orders += 1;
    entry.revenue += order.total ?? 0;
    byDate.set(date, entry);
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

/** Daily ad spend vs delivered revenue (from shipment COD amounts on `delivered_at`), spec 6.1. */
export function buildSpendRevenue(
  spend: { date: string; spend: number | null }[],
  delivered: { delivered_at: string; cod_amount: number | null }[],
): SpendRevenuePoint[] {
  const byDate = new Map<string, { spend: number; revenue: number }>();
  for (const row of spend) {
    const entry = byDate.get(row.date) ?? { spend: 0, revenue: 0 };
    entry.spend += row.spend ?? 0;
    byDate.set(row.date, entry);
  }
  for (const row of delivered) {
    if (!row.delivered_at) continue;
    const date = row.delivered_at.slice(0, 10);
    const entry = byDate.get(date) ?? { spend: 0, revenue: 0 };
    entry.revenue += row.cod_amount ?? 0;
    byDate.set(date, entry);
  }
  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { spend: s, revenue }]) => ({ date, spend: s, revenue }));
}

export function formatCurrency(value: number): string {
  return `Rs ${Math.round(value).toLocaleString("en-PK")}`;
}
