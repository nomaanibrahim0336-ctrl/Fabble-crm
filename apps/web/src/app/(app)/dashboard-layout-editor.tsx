"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import GridLayout from "react-grid-layout/legacy";
import { Check, GripVertical, RotateCcw, SlidersHorizontal, Star } from "lucide-react";

import { cn } from "@/lib/utils";

import type { KpiCardEntry } from "./dashboard-kpi-grid";
import {
  PerformanceSpotlightShell,
  PerformanceTileShell,
  type PerformanceCardEntry,
} from "./dashboard-performance-grid";
import {
  GRID_COLS,
  GRID_LAYOUT_STORAGE_KEY,
  buildDefaultGridLayout,
  mergeGridLayout,
  readGridLayout,
  WIDGET_SPOTLIGHT,
  widgetIdKpi,
  widgetIdPerf,
  widgetIdQueue,
  writeGridLayout,
  type DashboardGridLayoutItem,
} from "./dashboard-layout-merge";

import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";

const KPI_HIDDEN_KEY = "fabble.dashboard.hiddenKpis";
const PERF_HIDDEN_KEY = "fabble.dashboard.hiddenPerformance";
const SPOTLIGHT_KEY = "fabble.dashboard.performanceSpotlight";
const KPI_HERO_KEY = "fabble.dashboard.kpiHero";
const DEFAULT_SPOTLIGHT_ID = "status-distribution";
const DEFAULT_KPI_HERO_ID = "Revenue (delivered)";

const ROW_HEIGHT = 34;

export type DashboardQueueWidget = {
  id: string;
  node: ReactNode;
};

function readStringArray(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStringArray(key: string, value: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function readString(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    return raw && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function writeString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function DashboardGridItem({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="dashboard-grid-item group/grid-item flex h-full min-h-0 flex-col overflow-hidden rounded-[0.75rem]">
      <div className="dashboard-grid-item-bar flex shrink-0 items-center gap-1 border-b border-border/60 bg-muted/30 px-1 py-0.5">
        <button
          type="button"
          className="dashboard-drag-handle inline-flex h-7 w-7 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground active:cursor-grabbing"
          aria-label={label ? `Drag ${label}` : "Drag to reposition"}
          title="Drag to reposition"
        >
          <GripVertical className="h-4 w-4" />
        </button>
        {label ? (
          <span className="min-w-0 flex-1 truncate px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {label}
          </span>
        ) : (
          <span className="flex-1" />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}

export function DashboardLayoutEditor({
  kpiCards,
  performanceCards,
  rangeHint,
  queueWidgets,
}: {
  kpiCards: KpiCardEntry[];
  performanceCards: PerformanceCardEntry[];
  rangeHint: string;
  queueWidgets: DashboardQueueWidget[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1280);
  const [mounted, setMounted] = useState(false);
  const [layout, setLayout] = useState<DashboardGridLayoutItem[]>([]);
  const [hiddenKpi, setHiddenKpi] = useState<Set<string>>(new Set());
  const [hiddenPerf, setHiddenPerf] = useState<Set<string>>(new Set());
  const [spotlightPerfId, setSpotlightPerfId] = useState<string | null>(null);
  const [kpiHeroId, setKpiHeroId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
    setHiddenKpi(new Set(readStringArray(KPI_HIDDEN_KEY) ?? []));
    setHiddenPerf(new Set(readStringArray(PERF_HIDDEN_KEY) ?? []));
    setSpotlightPerfId(readString(SPOTLIGHT_KEY));
    setKpiHeroId(readString(KPI_HERO_KEY));
  }, []);

  useEffect(() => {
    if (!open) return;
    function onClick(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(node);
    setWidth(Math.floor(node.getBoundingClientRect().width));
    return () => observer.disconnect();
  }, [mounted]);

  const visibleKpis = useMemo(
    () => (mounted ? kpiCards.filter((c) => !hiddenKpi.has(c.id)) : kpiCards),
    [kpiCards, hiddenKpi, mounted],
  );

  const visiblePerf = useMemo(
    () => (mounted ? performanceCards.filter((c) => !hiddenPerf.has(c.id)) : performanceCards),
    [performanceCards, hiddenPerf, mounted],
  );

  const spotlightCard = useMemo(() => {
    if (visiblePerf.length === 0) return null;
    const preferred = spotlightPerfId ?? DEFAULT_SPOTLIGHT_ID;
    return visiblePerf.find((c) => c.id === preferred) ?? visiblePerf[0] ?? null;
  }, [visiblePerf, spotlightPerfId]);

  const perfTiles = useMemo(
    () => (spotlightCard ? visiblePerf.filter((c) => c.id !== spotlightCard.id) : visiblePerf),
    [visiblePerf, spotlightCard],
  );

  const heroKpi = useMemo(() => {
    if (visibleKpis.length === 0 || !spotlightCard) return null;
    const preferred = kpiHeroId ?? DEFAULT_KPI_HERO_ID;
    return visibleKpis.find((c) => c.id === preferred) ?? visibleKpis[0] ?? null;
  }, [visibleKpis, kpiHeroId, spotlightCard]);

  const topRowKpiWidgetId = heroKpi ? widgetIdKpi(heroKpi.id) : null;

  const widgetIds = useMemo(() => {
    const ids: string[] = [];
    if (spotlightCard) ids.push(WIDGET_SPOTLIGHT);
    for (const kpi of visibleKpis) ids.push(widgetIdKpi(kpi.id));
    for (const perf of perfTiles) ids.push(widgetIdPerf(perf.id));
    for (const queue of queueWidgets) ids.push(widgetIdQueue(queue.id));
    return ids;
  }, [spotlightCard, visibleKpis, perfTiles, queueWidgets]);

  useEffect(() => {
    if (!mounted) return;
    const saved = readGridLayout();
    setLayout(mergeGridLayout(saved, widgetIds, topRowKpiWidgetId));
  }, [mounted, widgetIds.join("|"), topRowKpiWidgetId]);

  const onLayoutChange = useCallback(
    (next: DashboardGridLayoutItem[]) => {
      const defaults = buildDefaultGridLayout(widgetIds, topRowKpiWidgetId);
      const defaultById = new Map(defaults.map((item) => [item.i, item]));
      const normalized = next.map((item) => {
        const base = defaultById.get(item.i);
        if (!base) return item;
        return { ...base, x: item.x, y: item.y, i: item.i };
      });
      setLayout(normalized);
      writeGridLayout(normalized);
    },
    [widgetIds, topRowKpiWidgetId],
  );

  function toggleKpi(id: string) {
    setHiddenKpi((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeStringArray(KPI_HIDDEN_KEY, [...next]);
      return next;
    });
  }

  function togglePerf(id: string) {
    setHiddenPerf((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeStringArray(PERF_HIDDEN_KEY, [...next]);
      return next;
    });
  }

  function setKpiHero(id: string) {
    setKpiHeroId(id);
    writeString(KPI_HERO_KEY, id);
  }

  function setSpotlight(id: string) {
    setSpotlightPerfId(id);
    writeString(SPOTLIGHT_KEY, id);
  }

  function resetAll() {
    setHiddenKpi(new Set());
    setHiddenPerf(new Set());
    setSpotlightPerfId(null);
    setKpiHeroId(null);
    try {
      localStorage.removeItem(KPI_HIDDEN_KEY);
      localStorage.removeItem(PERF_HIDDEN_KEY);
      localStorage.removeItem(SPOTLIGHT_KEY);
      localStorage.removeItem(KPI_HERO_KEY);
      localStorage.removeItem(GRID_LAYOUT_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setLayout(mergeGridLayout(null, widgetIds, topRowKpiWidgetId));
    setOpen(false);
  }

  const gridLayout = layout.filter((item) => widgetIds.includes(item.i));

  return (
    <section className="dash-item space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dashboard canvas</h2>
          <p className="text-[11px] text-muted-foreground">
            Spotlight + hero metric on the top row · drag the grip to move · {rangeHint.toLowerCase()} · saved on
            this device
          </p>
        </div>
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            aria-expanded={open}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Customize
          </button>
          {open ? (
            <div className="absolute right-0 z-30 mt-2 max-h-[min(70vh,26rem)] w-72 overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-lg">
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Spotlight (top chart)</p>
              {performanceCards.map((card) => {
                if (hiddenPerf.has(card.id)) return null;
                const active = spotlightCard?.id === card.id;
                return (
                  <button
                    key={`spot-${card.id}`}
                    type="button"
                    onClick={() => setSpotlight(card.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className="truncate">{card.label}</span>
                    <Star className={cn("h-4 w-4 shrink-0", active ? "fill-primary text-primary" : "text-muted-foreground")} />
                  </button>
                );
              })}
              <div className="my-1 border-t" />
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                Hero metric (top row, beside spotlight)
              </p>
              {kpiCards.map((card) => {
                if (hiddenKpi.has(card.id)) return null;
                const active = heroKpi?.id === card.id;
                return (
                  <button
                    key={`hero-kpi-${card.id}`}
                    type="button"
                    onClick={() => setKpiHero(card.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className="truncate">{card.label}</span>
                    <Star
                      className={cn(
                        "h-4 w-4 shrink-0",
                        active ? "fill-primary text-primary" : "text-muted-foreground",
                      )}
                    />
                  </button>
                );
              })}
              <div className="my-1 border-t" />
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Key metrics</p>
              {kpiCards.map((card) => {
                const visible = !hiddenKpi.has(card.id);
                return (
                  <button
                    key={`kpi-${card.id}`}
                    type="button"
                    onClick={() => toggleKpi(card.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className={cn(!visible && "text-muted-foreground")}>{card.label}</span>
                    <span
                      className={cn(
                        "flex h-4 w-4 items-center justify-center rounded border",
                        visible ? "border-primary bg-primary text-primary-foreground" : "border-input",
                      )}
                    >
                      {visible ? <Check className="h-3 w-3" /> : null}
                    </span>
                  </button>
                );
              })}
              <div className="my-1 border-t" />
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Performance charts</p>
              {performanceCards.map((card) => {
                const visible = !hiddenPerf.has(card.id);
                return (
                  <button
                    key={`perf-${card.id}`}
                    type="button"
                    onClick={() => togglePerf(card.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className={cn(!visible && "text-muted-foreground")}>{card.label}</span>
                    <span
                      className={cn(
                        "flex h-4 w-4 items-center justify-center rounded border",
                        visible ? "border-primary bg-primary text-primary-foreground" : "border-input",
                      )}
                    >
                      {visible ? <Check className="h-3 w-3" /> : null}
                    </span>
                  </button>
                );
              })}
              <div className="my-1 border-t" />
              <button
                type="button"
                onClick={resetAll}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset layout &amp; visibility
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div ref={containerRef} className="dashboard-grid-canvas w-full">
        {mounted && widgetIds.length > 0 ? (
          <GridLayout
            className="dashboard-grid-layout"
            width={width}
            layout={gridLayout}
            cols={GRID_COLS}
            rowHeight={ROW_HEIGHT}
            margin={[12, 12] as const}
            containerPadding={[0, 0] as const}
            onLayoutChange={(next) => onLayoutChange([...next])}
            draggableHandle=".dashboard-drag-handle"
            isResizable={false}
            compactType={null}
            preventCollision={false}
          >
            {spotlightCard ? (
              <div key={WIDGET_SPOTLIGHT}>
                <DashboardGridItem label="Spotlight">
                  <PerformanceSpotlightShell card={spotlightCard} />
                </DashboardGridItem>
              </div>
            ) : null}
            {visibleKpis.map((kpi) => {
              const id = widgetIdKpi(kpi.id);
              const isHero = heroKpi?.id === kpi.id;
              return (
                <div key={id}>
                  <DashboardGridItem label={isHero ? "Hero metric" : "Metric"}>
                    <div className="h-full p-0.5">{kpi.node}</div>
                  </DashboardGridItem>
                </div>
              );
            })}
            {perfTiles.map((card) => {
              const id = widgetIdPerf(card.id);
              return (
                <div key={id}>
                  <DashboardGridItem label="Performance">
                    <PerformanceTileShell card={card} />
                  </DashboardGridItem>
                </div>
              );
            })}
            {queueWidgets.map((queue) => {
              const id = widgetIdQueue(queue.id);
              return (
                <div key={id}>
                  <DashboardGridItem label="Queue">
                    <div className="h-full">{queue.node}</div>
                  </DashboardGridItem>
                </div>
              );
            })}
          </GridLayout>
        ) : null}
        {mounted && widgetIds.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            All dashboard tiles hidden — use Customize to show cards again.
          </p>
        ) : null}
      </div>
    </section>
  );
}
