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

const PRESETS: { value: DashboardRange; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "90d", label: "90D" },
];

const GRANULARITIES: { value: DashboardGranularity; label: string }[] = [
  { value: "hour", label: "Hourly" },
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
  { value: "year", label: "Yearly" },
];

const MORE_RANGES: { value: DashboardRange; label: string }[] = [
  { value: "yesterday", label: "Yesterday" },
  { value: "mtd", label: "Month to date" },
  { value: "previousMonth", label: "Previous month" },
  { value: "ytd", label: "Year to date" },
  { value: "custom", label: "Custom range" },
];

/**
 * Date-range + granularity selector for the Dashboard (spec 6.1): Today / 7D
 * / 30D / Custom range, plus a Daily / Monthly / Yearly bucketing toggle.
 * Both reflected in the URL and shared by the Orders/Revenue trend charts.
 */
export function DashboardRangeSelector({
  range,
  granularity,
  from,
  to,
}: {
  range: DashboardRange;
  /** Omit to hide the Daily/Monthly/Yearly toggle (e.g. on pages without a bucketed trend chart). */
  granularity?: DashboardGranularity;
  from: string;
  to: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [customFrom, setCustomFrom] = React.useState(from);
  const [customTo, setCustomTo] = React.useState(to);

  function setRange(next: DashboardRange) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("range", next);
    if (next !== "custom") {
      params.delete("from");
      params.delete("to");
    }
    router.push(`${pathname}?${params.toString()}`);
  }

  function setGranularity(next: DashboardGranularity) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("granularity", next);
    router.push(`${pathname}?${params.toString()}`);
  }

  function applyCustom(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams(searchParams.toString());
    params.set("range", "custom");
    params.set("from", customFrom);
    params.set("to", customTo);
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-card/70 p-1.5 shadow-sm backdrop-blur">
      <div className="flex gap-1">
        {PRESETS.map((preset) => (
          <Button
            key={preset.value}
            type="button"
            size="sm"
            variant={range === preset.value ? "default" : "ghost"}
            onClick={() => setRange(preset.value)}
          >
            {preset.label}
          </Button>
        ))}
        <Select
          aria-label="More date ranges"
          value={MORE_RANGES.some((item) => item.value === range) ? range : ""}
          onChange={(event) => setRange(event.target.value as DashboardRange)}
          className="h-9 w-[148px] border-0 bg-transparent text-xs shadow-none"
        >
          <option value="">More ranges</option>
          {MORE_RANGES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </Select>
      </div>
      {granularity ? (
        <div className="flex gap-1 border-l border-border/70 pl-1.5">
          {GRANULARITIES.map((g) => (
            <Button
              key={g.value}
              type="button"
              size="sm"
              variant={granularity === g.value ? "default" : "ghost"}
              onClick={() => setGranularity(g.value)}
            >
              {g.label}
            </Button>
          ))}
        </div>
      ) : null}
      {range === "custom" && (
        <form onSubmit={applyCustom} className="flex flex-wrap items-center gap-2 border-l border-border/70 pl-2">
          <Input
            type="date"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="w-36"
            required
          />
          <span className="text-sm text-muted-foreground">to</span>
          <Input
            type="date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="w-36"
            required
          />
          <Button type="submit" size="sm" variant="outline">
            Apply
          </Button>
        </form>
      )}
    </div>
  );
}
