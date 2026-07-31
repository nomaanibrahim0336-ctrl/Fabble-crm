"use client";

import { useCallback, useEffect, useState } from "react";
import { EXPENSE_CATEGORY_LABELS, MARKETING_CHANNEL_LABELS, type ProfitLossSummary } from "@fabble/shared";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

function currentMonthRange(): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const last = new Date(y, now.getMonth() + 1, 0).getDate();
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(last).padStart(2, "0")}` };
}

function fmt(n: number): string {
  return "PKR " + n.toLocaleString("en-PK", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function pct(n: number): string {
  return n.toFixed(1) + "%";
}

function StatCard({
  label,
  value,
  sub,
  highlight,
}: {
  label: string;
  value: number;
  sub?: string;
  highlight?: "pos" | "neg" | "neutral";
}) {
  const color =
    highlight === "pos"
      ? value >= 0
        ? "text-green-600 dark:text-green-400"
        : "text-destructive"
      : highlight === "neg"
      ? "text-destructive"
      : "text-foreground";
  return (
    <Card>
      <CardContent className="pt-5">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={`mt-1 text-xl font-semibold tabular-nums ${color}`}>{fmt(value)}</p>
        {sub ? <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p> : null}
      </CardContent>
    </Card>
  );
}

type WaterfallRow = { label: string; value: number; indent?: boolean; separator?: boolean; bold?: boolean };

function WaterfallTable({ rows }: { rows: WaterfallRow[] }) {
  return (
    <div className="space-y-1 text-sm">
      {rows.map(({ label, value, indent, bold, separator }, i) => (
        <div
          key={i}
          className={`flex items-center justify-between gap-2 py-1 ${separator ? "border-t border-border" : ""}`}
        >
          <span
            className={`${indent ? "pl-4" : ""} ${bold ? "font-semibold text-foreground" : "text-muted-foreground"}`}
          >
            {label}
          </span>
          <span
            className={`tabular-nums ${bold ? "font-semibold" : "font-medium"} ${
              bold ? (value >= 0 ? "text-green-600 dark:text-green-400" : "text-destructive") : ""
            }`}
          >
            {value < 0 ? `(${fmt(Math.abs(value))})` : fmt(value)}
          </span>
        </div>
      ))}
    </div>
  );
}

type DateRange = { from: string; to: string };

function lastMonthRange(): DateRange {
  const now = new Date();
  const y = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
  const m = now.getMonth() === 0 ? 12 : now.getMonth();
  const last = new Date(y, m, 0).getDate();
  return { from: `${y}-${String(m).padStart(2, "0")}-01`, to: `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}` };
}

function last30DaysRange(): DateRange {
  const to = new Date();
  const from = new Date(to);
  from.setDate(from.getDate() - 29);
  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
  };
}

const DATE_PRESETS: { label: string; range: () => DateRange }[] = [
  { label: "This month", range: currentMonthRange },
  { label: "Last month", range: lastMonthRange },
  { label: "Last 30 days", range: last30DaysRange },
];

export function PlSummary({ refreshKey = 0 }: { refreshKey?: number }) {
  const [range, setRange] = useState(currentMonthRange);
  const [summary, setSummary] = useState<ProfitLossSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (from: string, to: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/accounting/summary?from=${from}&to=${to}`, { cache: "no-store" });
      if (!res.ok) {
        setError("Could not load P&L summary.");
        return;
      }
      const data = (await res.json()) as { summary: ProfitLossSummary };
      setSummary(data.summary);
    } catch {
      setError("Network error loading summary.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range.from, range.to);
  }, [load, range, refreshKey]);

  return (
    <div className="space-y-4">
      {/* Date range + presets */}
      <div className="flex flex-wrap items-center gap-3">
        {DATE_PRESETS.map(({ label, range: makeRange }) => (
          <button
            key={label}
            type="button"
            onClick={() => setRange(makeRange())}
            className="h-9 rounded-lg border border-border bg-card px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {label}
          </button>
        ))}
        <div className="ml-2 flex items-center gap-2">
          <label className="text-sm font-medium text-muted-foreground" htmlFor="pl-from">From</label>
          <input
            id="pl-from"
            type="date"
            value={range.from}
            onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
            className="h-9 rounded-lg border border-border bg-card px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-muted-foreground" htmlFor="pl-to">To</label>
          <input
            id="pl-to"
            type="date"
            value={range.to}
            onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
            className="h-9 rounded-lg border border-border bg-card px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      </div>

      {error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : loading ? (
        <p className="text-sm text-muted-foreground">Loading summary…</p>
      ) : summary ? (
        <>
          {/* Key metrics */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Net Revenue (Delivered)" value={summary.net_revenue} />
            <StatCard label="Gross Profit" value={summary.gross_profit} sub={pct(summary.gross_margin_pct) + " margin"} highlight="pos" />
            <StatCard label="Net Profit / Loss" value={summary.net_profit} sub={pct(summary.net_margin_pct) + " margin"} highlight="pos" />
            <StatCard label="Avg Order Value" value={summary.average_order_value} sub={`${summary.order_count} orders`} highlight="neutral" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Full P&L waterfall */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Profit & Loss Statement</CardTitle>
                <p className="text-xs text-muted-foreground">
                  Sales are counted when orders are delivered in this period — not when placed (Shopify-style gross).
                </p>
              </CardHeader>
              <CardContent>
                <WaterfallTable
                  rows={[
                    { label: "Delivered Sales (Gross)", value: summary.gross_sales },
                    { label: "− Discounts", value: -summary.total_discounts, indent: true },
                    { label: "− Refunds", value: -summary.total_refunds, indent: true },
                    { label: "Net Revenue (Delivered)", value: summary.net_revenue, bold: true, separator: true },
                    { label: "− Cost of Goods (COGS)", value: -summary.cogs, indent: true },
                    { label: "Gross Profit", value: summary.gross_profit, bold: true, separator: true },
                    { label: "− Marketing Spend", value: -summary.total_marketing, indent: true },
                    { label: "− Outbound Logistics", value: -summary.outbound_logistics, indent: true },
                    { label: "− PPS / Payment Fees", value: -summary.pps_fees, indent: true },
                    { label: "− Failed Delivery Costs", value: -summary.failed_delivery, indent: true },
                    { label: "− Sales Commissions", value: -summary.commissions, indent: true },
                    { label: "− Fixed Overheads", value: -summary.total_fixed_overheads, indent: true },
                    { label: "Operating Profit", value: summary.operating_profit, bold: true, separator: true },
                    { label: "− Tax Expense", value: -summary.tax_expense, indent: true },
                    { label: "Net Profit / Loss", value: summary.net_profit, bold: true, separator: true },
                  ]}
                />
              </CardContent>
            </Card>

            <div className="space-y-4">
              {/* Marketing by channel */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm">Marketing by Channel</CardTitle>
                </CardHeader>
                <CardContent>
                  {summary.marketing_by_channel.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No marketing spend this period.</p>
                  ) : (
                    <div className="space-y-2">
                      {summary.marketing_by_channel.map((r) => (
                        <div key={r.channel} className="flex items-center justify-between gap-2 text-sm">
                          <span className="text-muted-foreground">
                            {MARKETING_CHANNEL_LABELS[r.channel]}
                          </span>
                          <span className="font-medium tabular-nums">{fmt(r.total)}</span>
                        </div>
                      ))}
                      <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-sm font-semibold">
                        <span>Total</span>
                        <span className="tabular-nums">{fmt(summary.total_marketing)}</span>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Fixed overheads by category */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm">Fixed Overheads by Category</CardTitle>
                </CardHeader>
                <CardContent>
                  {summary.fixed_overheads.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No overhead expenses this period.</p>
                  ) : (
                    <div className="space-y-2">
                      {summary.fixed_overheads.map((r) => (
                        <div key={r.category} className="flex items-center justify-between gap-2 text-sm">
                          <span className="text-muted-foreground">{EXPENSE_CATEGORY_LABELS[r.category]}</span>
                          <span className="font-medium tabular-nums">{fmt(r.total)}</span>
                        </div>
                      ))}
                      <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-sm font-semibold">
                        <span>Total</span>
                        <span className="tabular-nums">{fmt(summary.total_fixed_overheads)}</span>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
