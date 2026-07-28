"use client";

import dynamic from "next/dynamic";

/** Skeleton shown while recharts' JS chunk loads, sized to match the real chart so nothing shifts on swap-in. */
function chartLoading(height: number) {
  return function ChartLoading() {
    return <div className="skeleton-shimmer rounded-md bg-muted" style={{ height }} />;
  };
}

export const OrdersChart = dynamic(() => import("./dashboard-charts").then((m) => m.OrdersChart), {
  ssr: false,
  loading: chartLoading(240),
});

export const RevenueChart = dynamic(() => import("./dashboard-charts").then((m) => m.RevenueChart), {
  ssr: false,
  loading: chartLoading(320),
});

export const StatusFunnelChart = dynamic(() => import("./dashboard-charts").then((m) => m.StatusFunnelChart), {
  ssr: false,
  loading: chartLoading(200),
});

export const SpendRevenueChart = dynamic(() => import("./dashboard-charts").then((m) => m.SpendRevenueChart), {
  ssr: false,
  loading: chartLoading(320),
});

export const MessageVolumeChart = dynamic(() => import("./dashboard-charts").then((m) => m.MessageVolumeChart), {
  ssr: false,
  loading: chartLoading(240),
});

export const KpiSparkline = dynamic(() => import("./dashboard-charts").then((m) => m.KpiSparkline), {
  ssr: false,
  loading: chartLoading(36),
});
