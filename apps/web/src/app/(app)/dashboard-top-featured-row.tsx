"use client";

import { useEffect, useMemo, useState } from "react";

import type { KpiCardEntry } from "./dashboard-kpi-grid";
import {
  DASHBOARD_PREFS_EVENT,
  DEFAULT_KPI_HERO_ID,
  DEFAULT_SPOTLIGHT_ID,
  KPI_HIDDEN_KEY,
  KPI_HERO_KEY,
  PERF_HIDDEN_KEY,
  readString,
  readStringArray,
  SPOTLIGHT_KEY,
} from "./dashboard-featured-prefs";
import {
  PerformanceTileShell,
  type PerformanceCardEntry,
} from "./dashboard-performance-grid";

/**
 * Fixed top row: one pinned KPI (left) + one pinned performance chart (right).
 * Picks sync with Customize menus in the KPI and Performance sections.
 */
export function DashboardTopFeaturedRow({
  kpiCards,
  performanceCards,
}: {
  kpiCards: KpiCardEntry[];
  performanceCards: PerformanceCardEntry[];
}) {
  const [mounted, setMounted] = useState(false);
  const [prefsVersion, setPrefsVersion] = useState(0);

  useEffect(() => {
    setMounted(true);
    function onPrefsChange() {
      setPrefsVersion((v) => v + 1);
    }
    window.addEventListener(DASHBOARD_PREFS_EVENT, onPrefsChange);
    return () => window.removeEventListener(DASHBOARD_PREFS_EVENT, onPrefsChange);
  }, []);

  const { heroKpi, spotlightPerf } = useMemo(() => {
    void prefsVersion;
    if (!mounted) {
      return { heroKpi: null as KpiCardEntry | null, spotlightPerf: null as PerformanceCardEntry | null };
    }
    const hiddenKpi = new Set(readStringArray(KPI_HIDDEN_KEY) ?? []);
    const hiddenPerf = new Set(readStringArray(PERF_HIDDEN_KEY) ?? []);
    const visibleKpis = kpiCards.filter((c) => !hiddenKpi.has(c.id));
    const visiblePerf = performanceCards.filter((c) => !hiddenPerf.has(c.id));

    const heroId = readString(KPI_HERO_KEY) ?? DEFAULT_KPI_HERO_ID;
    const spotlightId = readString(SPOTLIGHT_KEY) ?? DEFAULT_SPOTLIGHT_ID;

    const heroKpi = visibleKpis.find((c) => c.id === heroId) ?? visibleKpis[0] ?? null;
    const spotlightPerf = visiblePerf.find((c) => c.id === spotlightId) ?? visiblePerf[0] ?? null;

    return { heroKpi, spotlightPerf };
  }, [mounted, prefsVersion, kpiCards, performanceCards]);

  if (!mounted || (!heroKpi && !spotlightPerf)) {
    return null;
  }

  return (
    <section className="dash-item space-y-2">
      <p className="text-[11px] text-muted-foreground">
        Top row · change pins in Key metrics or Performance Customize
      </p>
      <div className="flex flex-col items-stretch gap-4 lg:flex-row lg:justify-center lg:gap-10 xl:gap-14">
        {heroKpi ? (
          <div className="min-h-0 w-full lg:w-[30%] lg:max-w-[20rem] lg:shrink-0 xl:max-w-[22rem]">
            {heroKpi.node}
          </div>
        ) : null}
        {spotlightPerf ? (
          <div className="min-h-0 w-full lg:w-[30%] lg:max-w-[20rem] lg:shrink-0 xl:max-w-[22rem]">
            <PerformanceTileShell card={spotlightPerf} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
