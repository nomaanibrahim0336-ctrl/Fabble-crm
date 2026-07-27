"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Info, X } from "lucide-react";

import { cn } from "@/lib/utils";

import type { DashboardInsight } from "./dashboard-data";

const STORAGE_KEY = "fabble.dashboard.dismissedInsights";

/**
 * Dismissible operational highlights strip (Polaris-style). Hidden when empty
 * or when every insight has been dismissed in this browser.
 */
export function DashboardInsightsStrip({ insights }: { insights: DashboardInsight[] }) {
  const [dismissed, setDismissed] = React.useState<Set<string>>(new Set());
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setDismissed(new Set(JSON.parse(raw) as string[]));
    } catch {
      /* ignore */
    }
  }, []);

  function dismiss(id: string) {
    setDismissed((prev) => {
      const next = new Set(prev);
      next.add(id);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  const visible = mounted ? insights.filter((item) => !dismissed.has(item.id)) : insights;
  if (visible.length === 0) return null;

  return (
    <section className="insights-strip space-y-2 p-3 sm:p-4" role="region" aria-label="Insights">
      {visible.map((insight) => (
        <div key={insight.id} className="flex items-start gap-3">
          <span
            className={cn(
              "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md",
              insight.type === "critical" && "bg-destructive/10 text-destructive",
              insight.type === "warning" && "bg-[hsl(var(--chart-4)/0.15)] text-[hsl(var(--chart-4))]",
              insight.type === "info" && "bg-primary/10 text-primary",
            )}
          >
            {insight.type === "info" ? <Info className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm text-foreground">{insight.message}</p>
            {insight.action ? (
              <Link
                href={insight.action.href}
                className="mt-1 inline-flex text-sm font-medium text-primary underline-offset-4 hover:underline"
              >
                {insight.action.label}
              </Link>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Dismiss insight"
            onClick={() => dismiss(insight.id)}
            className="rounded-md p-1 text-muted-foreground hover:bg-background/70 hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </section>
  );
}
