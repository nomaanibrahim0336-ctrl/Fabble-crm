"use client";

import { BarChart3 } from "lucide-react";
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

import { chartTooltipStyle, useChartPalette } from "@/lib/use-chart-palette";

import type { DashboardGranularity } from "./dashboard-range";
import { DASHBOARD_COMPACT_CHART_HEIGHT, DASHBOARD_HERO_CHART_HEIGHT } from "./dashboard-tile-grid";

function performanceChartHeight(compact?: boolean, hero?: boolean, fallback = 240): number {
  if (hero) return DASHBOARD_HERO_CHART_HEIGHT;
  if (compact) return DASHBOARD_COMPACT_CHART_HEIGHT;
  return fallback;
}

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
  if (granularity === "week") {
    return `Week of ${new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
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

/**
 * Shared single-series area chart backing the Orders / Revenue trend boxes.
 * Colors come from the active theme palette so Light / Midnight / Charcoal /
 * Sunset / Commerce all tint strokes, fills, axes and tooltips consistently.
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
  height = 240,
  compact = false,
  hero = false,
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
  height?: number;
  compact?: boolean;
  hero?: boolean;
}) {
  const palette = useChartPalette();
  const chartHeight = height ?? performanceChartHeight(compact, hero, 240);
  if (data.length === 0) {
    return <EmptyChart label={emptyLabel} height={chartHeight} />;
  }
  const gradientId = `area-${dataKey}`;
  const axisProps = { tick: { fontSize: 11, fill: palette.axis }, stroke: palette.axis, tickLine: false as const };
  // Plot every day; thin out labels on long windows so the full trend stays readable.
  const tickInterval = data.length > 16 ? Math.ceil(data.length / 10) - 1 : 0;
  return (
    <ResponsiveContainer width="100%" height={chartHeight}>
      <AreaChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.14} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke={palette.grid} opacity={0.75} />
        <XAxis
          dataKey="date"
          {...axisProps}
          interval={tickInterval}
          minTickGap={8}
          tickFormatter={(value: string) => formatBucketLabel(value, granularity)}
        />
        <YAxis {...axisProps} allowDecimals={false} width={48} tickFormatter={yTickFormatter} />
        <Tooltip
          contentStyle={chartTooltipStyle(palette)}
          cursor={{ stroke: palette.cursor, strokeDasharray: "3 3" }}
          labelFormatter={(label: string) => formatBucketLabel(label, granularity)}
          formatter={(value: number) => [valueFormatter ? valueFormatter(value) : value, name]}
        />
        <Line
          type="monotone"
          dataKey={previousDataKey}
          name={`Previous ${name.toLowerCase()}`}
          stroke={palette.previous}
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
          activeDot={{ r: 4, strokeWidth: 0, fill: color }}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Orders trend, bucketed by the selected granularity (spec 6.1 Row 2). */
export function OrdersChart({
  data,
  granularity,
  compact = false,
  hero = false,
}: {
  data: DailySeriesPoint[];
  granularity: DashboardGranularity;
  compact?: boolean;
  hero?: boolean;
}) {
  const palette = useChartPalette();
  return (
    <TrendAreaChart
      data={data}
      dataKey="orders"
      name="Orders"
      color={palette.series1}
      emptyLabel="No orders in this range."
      granularity={granularity}
      previousDataKey="previousOrders"
      compact={compact}
      hero={hero}
    />
  );
}

/** Revenue (order value) trend, bucketed by the selected granularity (spec 6.1 Row 2). */
export function RevenueChart({
  data,
  granularity,
  compact = false,
  hero = false,
}: {
  data: DailySeriesPoint[];
  granularity: DashboardGranularity;
  compact?: boolean;
  hero?: boolean;
}) {
  const palette = useChartPalette();
  return (
    <TrendAreaChart
      data={data}
      dataKey="revenue"
      name="Revenue"
      color={palette.series2}
      emptyLabel="No revenue in this range."
      granularity={granularity}
      valueFormatter={(value) => `Rs ${value.toLocaleString("en-PK")}`}
      yTickFormatter={(value) => (value >= 1000 ? `${Math.round(value / 1000)}k` : `${value}`)}
      previousDataKey="previousRevenue"
      compact={compact}
      hero={hero}
      height={performanceChartHeight(compact, hero, 320)}
    />
  );
}

/** Order status distribution — vertical bars by status. */
export function StatusFunnelChart({
  data,
  compact = false,
  hero = false,
}: {
  data: FunnelPoint[];
  compact?: boolean;
  hero?: boolean;
}) {
  const palette = useChartPalette();
  const chartHeight = Math.max(hero ? DASHBOARD_HERO_CHART_HEIGHT + 16 : compact ? DASHBOARD_COMPACT_CHART_HEIGHT + 8 : 280, data.length * 30 + 35);
  if (data.every((d) => d.count === 0)) {
    return <EmptyChart label="No orders in this range." height={chartHeight} />;
  }
  const axisProps = {
    tick: { fontSize: hero ? 11 : compact ? 10 : 11, fill: palette.axis },
    stroke: palette.axis,
    tickLine: false as const,
  };
  return (
    <div className="max-h-[420px] overflow-y-auto">
    <ResponsiveContainer width="100%" height={chartHeight}>
      <ComposedChart layout="vertical" data={data} margin={{ top: 4, right: 12, left: 0, bottom: 4 }}>
        <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke={palette.grid} opacity={0.75} />
        <XAxis
          type="number"
          allowDecimals={false}
          {...axisProps}
        />
        <YAxis
          type="category"
          dataKey="label"
          interval={0}
          width={110}
          {...axisProps}
        />
        <Tooltip contentStyle={chartTooltipStyle(palette)} cursor={{ fill: palette.grid, opacity: 0.18 }} />
        <Bar dataKey="count" name="Orders" radius={[0, 4, 4, 0]} isAnimationActive={false}>
          {data.map((entry) => (
            <Cell key={entry.status} fill={palette.funnel[entry.status] ?? palette.series3} />
          ))}
        </Bar>
      </ComposedChart>
    </ResponsiveContainer>
    </div>
  );
}

/** Ad spend vs delivered revenue, dual axis (spec 6.1 Row 2). */
export function SpendRevenueChart({
  data,
  compact = false,
  hero = false,
}: {
  data: SpendRevenuePoint[];
  compact?: boolean;
  hero?: boolean;
}) {
  const palette = useChartPalette();
  const chartHeight = performanceChartHeight(compact, hero, 320);
  if (data.every((d) => d.spend === 0 && d.revenue === 0)) {
    return <EmptyChart label="No ad spend or revenue data for this range." height={chartHeight} />;
  }
  const axisProps = { tick: { fontSize: 11, fill: palette.axis }, stroke: palette.axis, tickLine: false as const };
  const tickInterval = data.length > 16 ? Math.ceil(data.length / 10) - 1 : 0;
  return (
    <ResponsiveContainer width="100%" height={chartHeight}>
      <ComposedChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke={palette.grid} opacity={0.75} />
        <XAxis
          dataKey="date"
          {...axisProps}
          interval={tickInterval}
          minTickGap={8}
          tickFormatter={(value: string) => formatBucketLabel(value, "day")}
        />
        <YAxis
          yAxisId="spend"
          {...axisProps}
          width={48}
          tickFormatter={(value) => (value >= 1000 ? `${Math.round(value / 1000)}k` : value)}
        />
        <YAxis
          yAxisId="revenue"
          orientation="right"
          {...axisProps}
          width={48}
          tickFormatter={(value) => (value >= 1000 ? `${Math.round(value / 1000)}k` : value)}
        />
        <Tooltip
          contentStyle={chartTooltipStyle(palette)}
          cursor={{ stroke: palette.cursor, strokeDasharray: "3 3" }}
          labelFormatter={(label: string) => formatBucketLabel(label, "day")}
          formatter={(value: number) => `Rs ${value.toLocaleString("en-PK")}`}
        />
        {!compact && !hero ? (
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ color: palette.axis }} />
        ) : null}
        <Bar
          yAxisId="spend"
          dataKey="spend"
          name="Ad spend"
          fill={palette.series4}
          radius={[4, 4, 0, 0]}
          animationDuration={700}
          animationEasing="ease-out"
        />
        <Line
          yAxisId="revenue"
          type="monotone"
          dataKey="revenue"
          name="Delivered revenue"
          stroke={palette.series5}
          strokeWidth={2.25}
          dot={false}
          activeDot={{ r: 4, strokeWidth: 0, fill: palette.series5 }}
          animationDuration={700}
          animationEasing="ease-out"
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Inbound/outbound support volume for Inbox analytics. */
export function MessageVolumeChart({
  data,
  compact = false,
  hero = false,
}: {
  data: MessageVolumePoint[];
  compact?: boolean;
  hero?: boolean;
}) {
  const palette = useChartPalette();
  const chartHeight = performanceChartHeight(compact, hero, 240);
  if (data.every((point) => point.inbound === 0 && point.outbound === 0)) {
    return <EmptyChart label="No customer messages in this range." height={chartHeight} />;
  }
  const axisProps = { tick: { fontSize: 11, fill: palette.axis }, stroke: palette.axis, tickLine: false as const };
  const tickInterval = data.length > 16 ? Math.ceil(data.length / 10) - 1 : 0;
  return (
    <ResponsiveContainer width="100%" height={chartHeight}>
      <AreaChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="inbox-inbound" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={palette.series3} stopOpacity={0.14} />
            <stop offset="100%" stopColor={palette.series3} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke={palette.grid} opacity={0.75} />
        <XAxis
          dataKey="date"
          {...axisProps}
          interval={tickInterval}
          minTickGap={8}
          tickFormatter={(value: string) => formatBucketLabel(value, "day")}
        />
        <YAxis {...axisProps} allowDecimals={false} width={36} />
        <Tooltip
          contentStyle={chartTooltipStyle(palette)}
          cursor={{ stroke: palette.cursor, strokeDasharray: "3 3" }}
          labelFormatter={(label: string) => formatBucketLabel(label, "day")}
        />
        {!compact && !hero ? (
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ color: palette.axis }} />
        ) : null}
        <Area
          type="monotone"
          dataKey="inbound"
          name="Inbound"
          stroke={palette.series3}
          strokeWidth={2}
          fill="url(#inbox-inbound)"
          isAnimationActive={false}
          activeDot={{ r: 4, strokeWidth: 0, fill: palette.series3 }}
        />
        <Line
          type="monotone"
          dataKey="outbound"
          name="Replies"
          stroke={palette.series2}
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
          activeDot={{ r: 4, strokeWidth: 0, fill: palette.series2 }}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

function EmptyChart({ label, height = 240 }: { label: string; height?: number }) {
  return (
    <div
      className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/20 px-4 text-center"
      style={{ height }}
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <BarChart3 className="h-4 w-4" />
      </span>
      <div className="space-y-0.5">
        <p className="text-xs font-medium text-foreground">No data for this period</p>
        <p className="max-w-[16rem] text-[11px] leading-relaxed text-muted-foreground">
          {label} Try another date range or confirm the relevant data source is connected.
        </p>
      </div>
    </div>
  );
}

/**
 * Tiny inline trend line for a KPI card (spec 6.1) — no axes, grid or tooltip,
 * just the daily shape of the metric with a soft gradient fill. Needs at least
 * two points to draw a line.
 */
export function KpiSparkline({
  id,
  data,
  tone = "sales",
  compact = false,
}: {
  id: string;
  data: number[];
  tone?: "sales" | "fulfillment" | "support" | "marketing" | "critical";
  compact?: boolean;
}) {
  const palette = useChartPalette();
  const stroke =
    tone === "fulfillment"
      ? palette.series3
      : tone === "support"
        ? palette.series2
        : tone === "marketing"
          ? palette.series4
          : tone === "critical"
            ? palette.series5
            : palette.series1;
  if (data.length < 2) return null;
  const points = data.map((value, index) => ({ index, value }));
  const gradientId = `spark-${id.replace(/[^a-zA-Z0-9]/g, "")}`;
  const chartHeight = compact ? 36 : 52;
  return (
    <ResponsiveContainer width="100%" height={chartHeight}>
      <AreaChart data={points} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity={0.35} />
            <stop offset="100%" stopColor={stroke} stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area
          type="monotone"
          dataKey="value"
          stroke={stroke}
          strokeWidth={1.75}
          fill={`url(#${gradientId})`}
          dot={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
