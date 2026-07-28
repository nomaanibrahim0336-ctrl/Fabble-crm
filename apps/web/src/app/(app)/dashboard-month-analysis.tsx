import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

import { OrdersChart, RevenueChart, StatusFunnelChart } from "./dashboard-charts-lazy";
import type { DailySeriesPoint, FunnelPoint } from "./dashboard-charts";
import { DASHBOARD_TILE_CARD_CLASS } from "./dashboard-tile-grid";
import { formatCurrency } from "./dashboard-data";

export interface DashboardMonthAnalysisProps {
  label: string;
  fromDate: string;
  toDate: string;
  revenueDelivered: number;
  orderCount: number;
  adSpend: number;
  trueRoas: number | null;
  dailySeries: DailySeriesPoint[];
  deliveredRevenueSeries: DailySeriesPoint[];
  funnel: FunnelPoint[];
}

/**
 * Calendar-month snapshot (PKT month-to-date). Shown when the dashboard range
 * is something other than MTD so custom / 7d / 30d views still expose current-month context.
 */
export function DashboardMonthAnalysis({
  label,
  fromDate,
  toDate,
  revenueDelivered,
  orderCount,
  adSpend,
  trueRoas,
  dailySeries,
  deliveredRevenueSeries,
  funnel,
}: DashboardMonthAnalysisProps) {
  const metrics = [
    { label: "Revenue (delivered)", value: formatCurrency(revenueDelivered) },
    { label: "Orders", value: orderCount.toLocaleString("en-PK") },
    { label: "Ad spend", value: formatCurrency(adSpend) },
    { label: "True ROAS", value: trueRoas === null ? "—" : trueRoas.toFixed(2) },
  ];

  return (
    <section className="dash-item space-y-3" aria-labelledby="dashboard-month-analysis-heading">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="dashboard-month-analysis-heading" className="text-base font-semibold text-foreground">
            This month analysis
          </h2>
          <p className="text-sm text-muted-foreground">
            {label} ({fromDate} – {toDate}) · always the current calendar month, independent of the range above
          </p>
        </div>
        <Badge variant="secondary" className="text-[10px] font-semibold uppercase tracking-wide">
          Month to date
        </Badge>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => (
          <div key={metric.label} className="chart-card rounded-lg px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              {metric.label}
            </p>
            <p className="mt-1 text-xl font-semibold tabular-nums tracking-tight text-foreground">{metric.value}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className={cn("chart-card p-4", DASHBOARD_TILE_CARD_CLASS)}>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Order velocity</p>
          <p className="mb-2 text-sm text-muted-foreground">Daily orders this month</p>
          <OrdersChart data={dailySeries} granularity="day" compact />
        </div>
        <div className={cn("chart-card p-4", DASHBOARD_TILE_CARD_CLASS)}>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Delivered revenue</p>
          <p className="mb-2 text-sm text-muted-foreground">Daily delivered COD this month</p>
          <RevenueChart data={deliveredRevenueSeries} granularity="day" compact />
        </div>
        <div className={cn("chart-card p-4", DASHBOARD_TILE_CARD_CLASS)}>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pipeline mix</p>
          <p className="mb-2 text-sm text-muted-foreground">Orders created this month</p>
          <StatusFunnelChart data={funnel} compact />
        </div>
      </div>
    </section>
  );
}
