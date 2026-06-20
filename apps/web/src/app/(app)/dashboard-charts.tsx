"use client";

import {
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

/** Orders & revenue by day (spec 6.1 Row 2). */
export function OrdersRevenueChart({ data }: { data: DailySeriesPoint[] }) {
  if (data.length === 0) {
    return <EmptyChart label="No orders in this range." />;
  }
  return (
    <ResponsiveContainer width="100%" height={240}>
      <ComposedChart data={data}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
        <XAxis dataKey="date" {...AXIS_PROPS} className="text-muted-foreground" />
        <YAxis yAxisId="left" {...AXIS_PROPS} className="text-muted-foreground" />
        <YAxis yAxisId="right" orientation="right" {...AXIS_PROPS} className="text-muted-foreground" />
        <Tooltip
          formatter={(value: number, name: string) =>
            name === "Revenue" ? [`Rs ${value.toLocaleString("en-PK")}`, name] : [value, name]
          }
        />
        <Line yAxisId="left" type="monotone" dataKey="orders" name="Orders" stroke="#6366f1" strokeWidth={2} dot={false} />
        <Line
          yAxisId="right"
          type="monotone"
          dataKey="revenue"
          name="Revenue"
          stroke="#22c55e"
          strokeWidth={2}
          dot={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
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
        <Bar dataKey="count" name="Orders" radius={[0, 4, 4, 0]}>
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
        <Bar dataKey="spend" name="Ad spend" fill="#f97316" radius={[4, 4, 0, 0]} />
        <Line type="monotone" dataKey="revenue" name="Delivered revenue" stroke="#22c55e" strokeWidth={2} dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

function EmptyChart({ label }: { label: string }) {
  return <div className="flex h-[240px] items-center justify-center text-sm text-muted-foreground">{label}</div>;
}
