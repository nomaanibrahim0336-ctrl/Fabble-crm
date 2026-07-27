"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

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
  | "ytd"
  | "custom";
export type DashboardGranularity = "hour" | "day" | "week" | "month" | "year";

/** Primary analysis windows — charts plot every day in the selected range. */
const PRESETS: { value: DashboardRange; label: string; hint: string }[] = [
  { value: "7d", label: "7 days", hint: "7 daily points" },
  { value: "30d", label: "30 days", hint: "30 daily points" },
  { value: "90d", label: "90 days", hint: "90 daily points" },
];

const MORE_RANGES: { value: DashboardRange; label: string }[] = [
  { value: "today", label: "Today (hourly)" },
  { value: "yesterday", label: "Yesterday (hourly)" },
  { value: "mtd", label: "Month to date (daily)" },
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

  function applyCustom(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams(searchParams.toString());
    params.set("range", "custom");
    params.set("from", customFrom);
    params.set("to", customTo);
    params.delete("granularity");
    router.push(`${pathname}?${params.toString()}`);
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
    </div>
  );
}
