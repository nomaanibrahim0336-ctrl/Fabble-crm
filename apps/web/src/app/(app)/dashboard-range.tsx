"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type DashboardRange = "today" | "7d" | "30d" | "custom";
export type DashboardGranularity = "day" | "month" | "year";

const PRESETS: { value: DashboardRange; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
];

const GRANULARITIES: { value: DashboardGranularity; label: string }[] = [
  { value: "day", label: "Daily" },
  { value: "month", label: "Monthly" },
  { value: "year", label: "Yearly" },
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
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex gap-1 rounded-md border p-1">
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
        <Button
          type="button"
          size="sm"
          variant={range === "custom" ? "default" : "ghost"}
          onClick={() => setRange("custom")}
        >
          Custom
        </Button>
      </div>
      {granularity ? (
        <div className="flex gap-1 rounded-md border p-1">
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
        <form onSubmit={applyCustom} className="flex items-center gap-2">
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
