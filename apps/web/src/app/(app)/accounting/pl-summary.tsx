"use client";

import { useCallback, useEffect, useState } from "react";
import { EXPENSE_CATEGORY_LABELS, type ProfitLossSummary } from "@fabble/shared";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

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

function StatCard({ label, value, highlight }: { label: string; value: number; highlight?: "pos" | "neg" | "neutral" }) {
  const color =
    highlight === "pos"
      ? value >= 0 ? "text-green-600 dark:text-green-400" : "text-destructive"
      : highlight === "neg"
      ? "text-destructive"
      : "text-foreground";
  return (
    <Card>
      <CardContent className="pt-5">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={`mt-1 text-xl font-semibold tabular-nums ${color}`}>{fmt(value)}</p>
      </CardContent>
    </Card>
  );
}

export function PlSummary() {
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
  }, [load, range]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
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
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Revenue (COD collected)" value={summary.revenue} />
            <StatCard label="Cost of Goods (COGS)" value={summary.cogs} highlight="neg" />
            <StatCard label="Gross Profit" value={summary.gross_profit} highlight="pos" />
            <StatCard label="Net Profit" value={summary.net_profit} highlight="pos" />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Expenses by category</CardTitle>
                <CardDescription className="text-xs">
                  Total: {fmt(summary.total_expenses)} · {summary.order_count} delivered orders
                </CardDescription>
              </CardHeader>
              <CardContent>
                {summary.expenses.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No expenses recorded for this period.</p>
                ) : (
                  <div className="space-y-2">
                    {summary.expenses.map((e) => (
                      <div key={e.category} className="flex items-center justify-between gap-2 text-sm">
                        <span className="text-muted-foreground">{EXPENSE_CATEGORY_LABELS[e.category]}</span>
                        <span className="font-medium tabular-nums">{fmt(e.total)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Period breakdown</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2 text-sm">
                  {[
                    { label: "Revenue", value: summary.revenue },
                    { label: "− Cost of Goods", value: -summary.cogs },
                    { label: "= Gross Profit", value: summary.gross_profit },
                    { label: "− Total Expenses", value: -summary.total_expenses },
                    { label: "= Net Profit / Loss", value: summary.net_profit },
                  ].map(({ label, value }) => (
                    <div key={label} className="flex items-center justify-between gap-2">
                      <span className={label.startsWith("=") ? "font-semibold text-foreground" : "text-muted-foreground"}>
                        {label}
                      </span>
                      <span
                        className={`tabular-nums font-medium ${
                          label.startsWith("=")
                            ? value >= 0 ? "text-green-600 dark:text-green-400" : "text-destructive"
                            : value < 0 ? "text-destructive" : ""
                        }`}
                      >
                        {fmt(Math.abs(value))}
                      </span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
