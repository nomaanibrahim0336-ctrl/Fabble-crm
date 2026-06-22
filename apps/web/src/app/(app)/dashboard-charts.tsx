"use client";

import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { DashboardGranularity } from "./dashboard-range";

/** Renders a bucket key ("2026-06-19" / "2026-06" / "2026") as a readable label. */
function formatBucketLabel(value: string, granularity: DashboardGranularity): string {
  if (granularity === "year") return value;
  if (granularity === "month") {
    const [year, month] = value.split("-");
    return new Date(Number(year), Number(month) - 1, 1).toLocaleDateString("en-US", {
      month: "short",
      year: "numeric",
    });
  }
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export interface DailySeriesPoint {
  date: string;
  orders: number;
  revenue: number;
}

export interface SpendRevenuePoint {
  date: string;
  spend: number;
  revenue: number;
}

export interface FunnelPoint {
  status: string;
  label: string;
  count: number;
}

const AXIS_PROPS = { tick: { fontSize: 12 }, stroke: "currentColor" };

/**
 * Per-status bar colours for the order funnel: grey (early/unconfirmed) →
 * blue/indigo (in-progress) → amber/orange (shipping) → green (delivered).
 * Reading the funnel top-to-bottom tells the fulfilment story at a glance.
 */
const FUNNEL_COLORS: Record<string, string> = {
  new: "#94a3b8",
  confirming: "#64748b",
  confirmed: "#3b82f6",
  packed: "#6366f1",
  booked: "#f59e0b",
  in_transit: "#f97316",
  delivered: "#22c55e",
};

/**
 * Shared single-series area chart backing the daily Orders / Revenue trend
 * boxes. A soft gradient fill keeps even a single day legible (a dot is shown
 * when there are ≤2 points, where a bare line would not draw).
 */
function TrendAreaChart({
  data,
  dataKey,
  name,
  color,
  emptyLabel,
  granularity,
  valueFormatter,
  yTickFormatter,
}: {
  data: DailySeriesPoint[];
  dataKey: "orders" | "revenue";
  name: string;
  color: string;
  emptyLabel: string;
  granularity: DashboardGranularity;
  valueFormatter?: (value: number) => string;
  yTickFormatter?: (value: number) => string;
}) {
  if (data.length === 0) {
    return <EmptyChart label={emptyLabel} />;
  }
  const gradientId = `area-${dataKey}`;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.3} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
        <XAxis
          dataKey="date"
          {...AXIS_PROPS}
          className="text-muted-foreground"
          tickFormatter={(value: string) => formatBucketLabel(value, granularity)}
        />
        <YAxis
          {...AXIS_PROPS}
          className="text-muted-foreground"
          allowDecimals={false}
          width={48}
          tickFormatter={yTickFormatter}
        />
        <Tooltip
          labelFormatter={(label: string) => formatBucketLabel(label, granularity)}
          formatter={(value: number) => [valueFormatter ? valueFormatter(value) : value, name]}
        />
        <Area
          type="monotone"
          dataKey={dataKey}
          name={name}
          stroke={color}
          strokeWidth={2}
          fill={`url(#${gradientId})`}
          dot={data.length <= 2}
          animationDuration={700}
          animationEasing="ease-out"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Orders trend, bucketed by the selected granularity (spec 6.1 Row 2). */
export function OrdersChart({ data, granularity }: { data: DailySeriesPoint[]; granularity: DashboardGranularity }) {
  return (
    <TrendAreaChart
      data={data}
      dataKey="orders"
      name="Orders"
      color="#2563eb"
      emptyLabel="No orders in this range."
      granularity={granularity}
    />
  );
}

/** Revenue (order value) trend, bucketed by the selected granularity (spec 6.1 Row 2). */
export function RevenueChart({ data, granularity }: { data: DailySeriesPoint[]; granularity: DashboardGranularity }) {
  return (
    <TrendAreaChart
      data={data}
      dataKey="revenue"
      name="Revenue"
      color="#16a34a"
      emptyLabel="No revenue in this range."
      granularity={granularity}
      valueFormatter={(value) => `Rs ${value.toLocaleString("en-PK")}`}
      yTickFormatter={(value) => (value >= 1000 ? `${Math.round(value / 1000)}k` : `${value}`)}
    />
  );
}

/** Order status funnel new → confirmed → booked → delivered (spec 6.1 Row 2). */
export function StatusFunnelChart({ data }: { data: FunnelPoint[] }) {
  if (data.every((d) => d.count === 0)) {
    return <EmptyChart label="No orders in this range." />;
  }
  return (
    <ResponsiveContainer width="100%" height={240}>
      <ComposedChart data={data} layout="vertical" margin={{ left: 16 }}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
        <XAxis type="number" allowDecimals={false} {...AXIS_PROPS} className="text-muted-foreground" />
        <YAxis type="category" dataKey="label" width={110} {...AXIS_PROPS} className="text-muted-foreground" />
        <Tooltip />
        <Bar dataKey="count" name="Orders" radius={[0, 4, 4, 0]} animationDuration={700} animationEasing="ease-out">
          {data.map((entry) => (
            <Cell key={entry.status} fill={FUNNEL_COLORS[entry.status] ?? "#6366f1"} />
          ))}
        </Bar>
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Ad spend vs delivered revenue, dual axis (spec 6.1 Row 2). */
export function SpendRevenueChart({ data }: { data: SpendRevenuePoint[] }) {
  if (data.every((d) => d.spend === 0 && d.revenue === 0)) {
    return <EmptyChart label="No ad spend or revenue data for this range." />;
  }
  return (
    <ResponsiveContainer width="100%" height={240}>
      <ComposedChart data={data}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
        <XAxis dataKey="date" {...AXIS_PROPS} className="text-muted-foreground" />
        <YAxis {...AXIS_PROPS} className="text-muted-foreground" />
        <Tooltip formatter={(value: number) => `Rs ${value.toLocaleString("en-PK")}`} />
        <Bar
          dataKey="spend"
          name="Ad spend"
          fill="#f97316"
          radius={[4, 4, 0, 0]}
          animationDuration={700}
          animationEasing="ease-out"
        />
        <Line
          type="monotone"
          dataKey="revenue"
          name="Delivered revenue"
          stroke="#22c55e"
          strokeWidth={2}
          dot={false}
          animationDuration={700}
          animationEasing="ease-out"
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

function EmptyChart({ label }: { label: string }) {
  return <div className="flex h-[240px] items-center justify-center text-sm text-muted-foreground">{label}</div>;
}

/**
 * Tiny inline trend line for a KPI card (spec 6.1) — no axes, grid or tooltip,
 * just the daily shape of the metric with a soft gradient fill. Needs at least
 * two points to draw a line.
 */
export function KpiSparkline({ id, data, color }: { id: string; data: number[]; color: string }) {
  if (data.length < 2) return null;
  const points = data.map((value, index) => ({ index, value }));
  const gradientId = `spark-${id.replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <ResponsiveContainer width="100%" height={36}>
      <AreaChart data={points} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.35} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area
          type="monotone"
          dataKey="value"
          stroke={color}
          strokeWidth={1.75}
          fill={`url(#${gradientId})`}
          dot={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
