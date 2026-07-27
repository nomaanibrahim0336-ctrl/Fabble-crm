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

/** Primary analysis windows — charts auto-bucket for readable trend shapes. */
const PRESETS: { value: DashboardRange; label: string; hint: string }[] = [
  { value: "7d", label: "7 days", hint: "Daily trend" },
  { value: "30d", label: "30 days", hint: "Weekly trend" },
  { value: "90d", label: "90 days", hint: "Weekly trend" },
];

const MORE_RANGES: { value: DashboardRange; label: string }[] = [
  { value: "today", label: "Today (hourly)" },
  { value: "yesterday", label: "Yesterday (hourly)" },
  { value: "mtd", label: "Month to date" },
  { value: "previousMonth", label: "Previous month" },
  { value: "ytd", label: "Year to date" },
  { value: "custom", label: "Custom range" },
];

/**
 * Range selector for dashboard trend charts. Choosing 7 / 30 / 90 days drives
 * the analysis window; chart granularity is chosen automatically for that span
 * (daily on short windows, weekly on longer ones) so graphs stay easy to read.
 */
export function DashboardRangeSelector({
  range,
  from,
  to,
  trendHint,
}: {
  range: DashboardRange;
  from: string;
  to: string;
  /** Short label of the active chart bucket, e.g. "Daily points". */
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
    // Drop stale manual granularity so each range gets its best default bucket.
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
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-card/70 p-1.5 shadow-sm backdrop-blur">
      <div className="flex gap-1">
        {PRESETS.map((preset) => (
          <Button
            key={preset.value}
            type="button"
            size="sm"
            variant={range === preset.value ? "default" : "ghost"}
            title={preset.hint}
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
          className="h-9 w-[160px] border-0 bg-transparent text-xs shadow-none"
        >
          <option value="">More ranges</option>
          {MORE_RANGES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </Select>
      </div>
      {trendHint ? (
        <span className="hidden rounded-md border border-border/60 bg-background/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground sm:inline-flex">
          Charts: {trendHint}
        </span>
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
