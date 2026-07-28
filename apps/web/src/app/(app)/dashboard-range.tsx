"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Download, FileSpreadsheet, Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

export type DashboardRange =
  | "today"
  | "yesterday"
  | "7d"
  | "30d"
  | "90d"
  | "mtd"
  | "previousMonth"
  | "last3Months"
  | "last6Months"
  | "last12Months"
  | "ytd"
  | "custom";
export type DashboardGranularity = "hour" | "day" | "week" | "month" | "year";

/** Primary analysis windows — charts plot every day in the selected range. */
const PRESETS: { value: DashboardRange; label: string; hint: string }[] = [
  { value: "7d", label: "7 days", hint: "7 daily points" },
  { value: "30d", label: "30 days", hint: "30 daily points" },
  { value: "90d", label: "90 days", hint: "90 daily points" },
  { value: "mtd", label: "This month", hint: "Month to date · compares to same days last month" },
];

/** Calendar-month windows — one point per month, compared to the prior block of months. */
const MONTHLY_COMPARE_PRESETS: { value: DashboardRange; label: string; hint: string }[] = [
  { value: "last3Months", label: "3 mo", hint: "Last 3 calendar months · vs prior 3 months" },
  { value: "last6Months", label: "6 mo", hint: "Last 6 calendar months · vs prior 6 months" },
  { value: "last12Months", label: "12 mo", hint: "Last 12 calendar months · vs prior 12 months" },
];

const MORE_RANGES: { value: DashboardRange; label: string }[] = [
  { value: "today", label: "Today (hourly)" },
  { value: "yesterday", label: "Yesterday (hourly)" },
  { value: "previousMonth", label: "Previous month (daily)" },
  { value: "ytd", label: "Year to date" },
  { value: "custom", label: "Custom range" },
];

/**
 * Range selector for dashboard trend charts. Choosing 7 / 30 / 90 days sets
 * the analysis window; charts show day-by-day points for the full span.
 */
export function DashboardRangeSelector({
  range,
  from,
  to,
}: {
  range: DashboardRange;
  from: string;
  to: string;
  /** @deprecated Integrated into the page subtitle; kept optional for callers. */
  trendHint?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [customFrom, setCustomFrom] = React.useState(from);
  const [customTo, setCustomTo] = React.useState(to);
  const [exportOpen, setExportOpen] = React.useState(false);
  const exportRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!exportOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (exportRef.current && !exportRef.current.contains(event.target as Node)) setExportOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [exportOpen]);

  function setRange(next: DashboardRange) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("range", next);
    params.delete("granularity");
    if (next !== "custom") {
      params.delete("from");
      params.delete("to");
    }
    router.push(`${pathname}?${params.toString()}`);
  }

  const monthlyCompareActive = MONTHLY_COMPARE_PRESETS.some((preset) => preset.value === range);

  function applyCustom(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams(searchParams.toString());
    params.set("range", "custom");
    params.set("from", customFrom);
    params.set("to", customTo);
    params.delete("granularity");
    router.push(`${pathname}?${params.toString()}`);
  }

  function exportKpis() {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-dashboard-kpi]")).map((element) => [
      element.dataset.kpiLabel ?? "",
      element.dataset.kpiValue ?? "",
    ]);
    const escape = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const csv = [["Metric", "Value"], ...rows].map((row) => row.map(escape).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `fabble-dashboard-${from}-to-${to}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setExportOpen(false);
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex flex-wrap gap-1 rounded-lg border border-border bg-card p-1">
        {PRESETS.map((preset) => (
          <Button
            key={preset.value}
            type="button"
            size="sm"
            variant={range === preset.value ? "default" : "ghost"}
            title={preset.hint}
            className="h-8 rounded-md px-2.5 text-xs"
            onClick={() => setRange(preset.value)}
          >
            {preset.label}
          </Button>
        ))}
        <Select
          aria-label="More date ranges"
          value={MORE_RANGES.some((item) => item.value === range) ? range : ""}
          onChange={(event) => {
            if (!event.target.value) return;
            setRange(event.target.value as DashboardRange);
          }}
          className="h-8 w-[148px] border-0 bg-transparent text-xs shadow-none"
        >
          <option value="">More ranges</option>
          {MORE_RANGES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </Select>
      </div>
      <div
        className="flex flex-wrap gap-1 rounded-lg border border-border bg-card p-1"
        role="group"
        aria-label="Monthly comparison ranges"
      >
        <span className="hidden px-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground sm:inline-flex sm:items-center">
          Monthly
        </span>
        {MONTHLY_COMPARE_PRESETS.map((preset) => (
          <Button
            key={preset.value}
            type="button"
            size="sm"
            variant={range === preset.value ? "default" : "ghost"}
            title={preset.hint}
            className="h-8 rounded-md px-2.5 text-xs"
            onClick={() => setRange(preset.value)}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      {monthlyCompareActive ? (
        <span className="text-[11px] text-muted-foreground">Month-by-month vs prior period</span>
      ) : null}
      {range === "custom" && (
        <form onSubmit={applyCustom} className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="h-8 w-36"
            required
          />
          <span className="text-xs text-muted-foreground">to</span>
          <Input
            type="date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="h-8 w-36"
            required
          />
          <Button type="submit" size="sm" variant="outline" className="h-8">
            Apply
          </Button>
        </form>
      )}
      <div className="relative" ref={exportRef}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-9 gap-1.5 bg-card"
          onClick={() => setExportOpen((value) => !value)}
          aria-expanded={exportOpen}
        >
          <Download className="h-3.5 w-3.5" />
          Export
          <ChevronDown className="h-3 w-3 text-muted-foreground" />
        </Button>
        {exportOpen ? (
          <div className="absolute right-0 z-30 mt-2 w-56 overflow-hidden rounded-xl border bg-popover p-1.5 shadow-xl">
            <button
              type="button"
              onClick={exportKpis}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted"
            >
              <FileSpreadsheet className="h-4 w-4 text-muted-foreground" />
              Export KPI summary (CSV)
            </button>
            <button
              type="button"
              onClick={() => {
                setExportOpen(false);
                window.print();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted"
            >
              <Printer className="h-4 w-4 text-muted-foreground" />
              Print / save as PDF
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
