"use client";

import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { DashboardGranularity } from "./dashboard-range";

/** Renders a bucket key ("2026-06-19" / "2026-06" / "2026") as a readable label. */
function formatBucketLabel(value: string, granularity: DashboardGranularity): string {
  if (granularity === "year") return value;
  if (granularity === "hour") {
    const hour = Number(value.slice(11, 13));
    return new Date(2020, 0, 1, hour).toLocaleTimeString("en-PK", { hour: "numeric" });
  }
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
  previousOrders?: number;
  previousRevenue?: number;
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

export interface MessageVolumePoint {
  date: string;
  inbound: number;
  outbound: number;
}

const AXIS_PROPS = { tick: { fontSize: 11 }, stroke: "hsl(var(--muted-foreground))", tickLine: false };
const TOOLTIP_STYLE = {
  borderRadius: 12,
  border: "1px solid hsl(var(--border))",
  background: "hsl(var(--popover))",
  color: "hsl(var(--popover-foreground))",
  boxShadow: "0 12px 32px hsl(var(--foreground) / 0.12)",
};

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
  previousDataKey,
}: {
  data: DailySeriesPoint[];
  dataKey: "orders" | "revenue";
  name: string;
  color: string;
  emptyLabel: string;
  granularity: DashboardGranularity;
  valueFormatter?: (value: number) => string;
  yTickFormatter?: (value: number) => string;
  previousDataKey: "previousOrders" | "previousRevenue";
}) {
  if (data.length === 0) {
    return <EmptyChart label={emptyLabel} />;
  }
  const gradientId = `area-${dataKey}`;
  return (
    <ResponsiveContainer width="100%" height={272}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.3} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.65} />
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
          contentStyle={TOOLTIP_STYLE}
          cursor={{ stroke: "hsl(var(--muted-foreground))", strokeDasharray: "3 3" }}
          labelFormatter={(label: string) => formatBucketLabel(label, granularity)}
          formatter={(value: number) => [valueFormatter ? valueFormatter(value) : value, name]}
        />
        <Line
          type="monotone"
          dataKey={previousDataKey}
          name={`Previous ${name.toLowerCase()}`}
          stroke="hsl(var(--muted-foreground))"
          strokeDasharray="5 5"
          strokeWidth={1.5}
          dot={false}
          isAnimationActive={false}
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
      color="hsl(var(--accent-grad-start))"
      emptyLabel="No orders in this range."
      granularity={granularity}
      previousDataKey="previousOrders"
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
      color="hsl(var(--accent-grad-end))"
      emptyLabel="No revenue in this range."
      granularity={granularity}
      valueFormatter={(value) => `Rs ${value.toLocaleString("en-PK")}`}
      yTickFormatter={(value) => (value >= 1000 ? `${Math.round(value / 1000)}k` : `${value}`)}
      previousDataKey="previousRevenue"
    />
  );
}

/** Order status funnel new → confirmed → booked → delivered (spec 6.1 Row 2). */
export function StatusFunnelChart({ data }: { data: FunnelPoint[] }) {
  if (data.every((d) => d.count === 0)) {
    return <EmptyChart label="No orders in this range." />;
  }
  return (
    <ResponsiveContainer width="100%" height={272}>
      <ComposedChart data={data} layout="vertical" margin={{ left: 16 }}>
        <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.65} />
        <XAxis type="number" allowDecimals={false} {...AXIS_PROPS} className="text-muted-foreground" />
        <YAxis type="category" dataKey="label" width={110} {...AXIS_PROPS} className="text-muted-foreground" />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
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
    <ResponsiveContainer width="100%" height={272}>
      <ComposedChart data={data}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.65} />
        <XAxis dataKey="date" {...AXIS_PROPS} tickFormatter={(value: string) => formatBucketLabel(value, "day")} />
        <YAxis yAxisId="spend" {...AXIS_PROPS} width={48} tickFormatter={(value) => (value >= 1000 ? `${Math.round(value / 1000)}k` : value)} />
        <YAxis yAxisId="revenue" orientation="right" {...AXIS_PROPS} width={48} tickFormatter={(value) => (value >= 1000 ? `${Math.round(value / 1000)}k` : value)} />
        <Tooltip contentStyle={TOOLTIP_STYLE} labelFormatter={(label: string) => formatBucketLabel(label, "day")} formatter={(value: number) => `Rs ${value.toLocaleString("en-PK")}`} />
        <Legend iconType="circle" iconSize={8} />
        <Bar
          yAxisId="spend"
          dataKey="spend"
          name="Ad spend"
          fill="#f97316"
          radius={[4, 4, 0, 0]}
          animationDuration={700}
          animationEasing="ease-out"
        />
        <Line
          yAxisId="revenue"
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

/** Inbound/outbound support volume for Inbox analytics. */
export function MessageVolumeChart({ data }: { data: MessageVolumePoint[] }) {
  if (data.every((point) => point.inbound === 0 && point.outbound === 0)) {
    return <EmptyChart label="No customer messages in this range." />;
  }
  return (
    <ResponsiveContainer width="100%" height={272}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id="inbox-inbound" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#8b5cf6" stopOpacity={0.35} />
            <stop offset="100%" stopColor="#8b5cf6" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.65} />
        <XAxis dataKey="date" {...AXIS_PROPS} tickFormatter={(value: string) => formatBucketLabel(value, "day")} />
        <YAxis {...AXIS_PROPS} allowDecimals={false} width={36} />
        <Tooltip contentStyle={TOOLTIP_STYLE} labelFormatter={(label: string) => formatBucketLabel(label, "day")} />
        <Legend iconType="circle" iconSize={8} />
        <Area type="monotone" dataKey="inbound" name="Inbound" stroke="#8b5cf6" strokeWidth={2.5} fill="url(#inbox-inbound)" />
        <Line type="monotone" dataKey="outbound" name="Replies" stroke="hsl(var(--accent-grad-end))" strokeWidth={2} dot={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

function EmptyChart({ label }: { label: string }) {
  return <div className="flex h-[272px] items-center justify-center text-sm text-muted-foreground">{label}</div>;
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
