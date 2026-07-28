export const GRID_LAYOUT_STORAGE_KEY = "fabble.dashboard.freeformLayout";
export const GRID_COLS = 12;

export interface DashboardGridLayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
}

export function widgetIdKpi(label: string): string {
  return `kpi:${label}`;
}

export function widgetIdPerf(id: string): string {
  return `perf:${id}`;
}

export function widgetIdQueue(id: string): string {
  return `queue:${id}`;
}

export const WIDGET_SPOTLIGHT = "spotlight";

/** Default positions: spotlight + hero KPI share row 0, then KPI / perf / queue grids. */
export function buildDefaultGridLayout(
  widgetIds: string[],
  topRowKpiWidgetId: string | null,
): DashboardGridLayoutItem[] {
  const layout: DashboardGridLayoutItem[] = [];
  let y = 0;
  const topRowH = 6;
  const hasSpotlight = widgetIds.includes(WIDGET_SPOTLIGHT);
  const heroOnTopRow =
    topRowKpiWidgetId != null && widgetIds.includes(topRowKpiWidgetId) && hasSpotlight;

  if (heroOnTopRow) {
    layout.push({
      i: WIDGET_SPOTLIGHT,
      x: 0,
      y: 0,
      w: 8,
      h: topRowH,
      minW: 4,
      minH: 4,
    });
    layout.push({
      i: topRowKpiWidgetId,
      x: 8,
      y: 0,
      w: 4,
      h: topRowH,
      minW: 2,
      minH: 4,
    });
    y = topRowH;
  } else if (hasSpotlight) {
    layout.push({
      i: WIDGET_SPOTLIGHT,
      x: 0,
      y: 0,
      w: GRID_COLS,
      h: topRowH,
      minW: 4,
      minH: 4,
    });
    y = topRowH;
  }

  const kpis = widgetIds.filter((id) => id.startsWith("kpi:"));
  const gridKpis = heroOnTopRow ? kpis.filter((id) => id !== topRowKpiWidgetId) : kpis;
  gridKpis.forEach((id, index) => {
    const row = Math.floor(index / 3);
    const col = index % 3;
    layout.push({
      i: id,
      x: col * 4,
      y: y + row * 4,
      w: 4,
      h: 4,
      minW: 2,
      minH: 3,
    });
  });
  if (gridKpis.length > 0) {
    y += Math.ceil(gridKpis.length / 3) * 4;
  }

  const perfs = widgetIds.filter((id) => id.startsWith("perf:"));
  perfs.forEach((id, index) => {
    const row = Math.floor(index / 3);
    const col = index % 3;
    layout.push({
      i: id,
      x: col * 4,
      y: y + row * 5,
      w: 4,
      h: 5,
      minW: 2,
      minH: 4,
    });
  });
  if (perfs.length > 0) {
    y += Math.ceil(perfs.length / 3) * 5;
  }

  const queues = widgetIds.filter((id) => id.startsWith("queue:"));
  queues.forEach((id, index) => {
    const row = Math.floor(index / 3);
    const col = index % 3;
    layout.push({
      i: id,
      x: col * 4,
      y: y + row * 5,
      w: 4,
      h: 5,
      minW: 2,
      minH: 4,
    });
  });

  return layout;
}

export function mergeGridLayout(
  saved: DashboardGridLayoutItem[] | null,
  widgetIds: string[],
  topRowKpiWidgetId: string | null,
): DashboardGridLayoutItem[] {
  const defaults = buildDefaultGridLayout(widgetIds, topRowKpiWidgetId);
  const defaultById = new Map(defaults.map((item) => [item.i, item]));
  const savedById = new Map(saved?.map((item) => [item.i, item]) ?? []);

  return widgetIds.map((id) => {
    const base = defaultById.get(id);
    const prev = savedById.get(id);
    if (!base) {
      return prev ?? { i: id, x: 0, y: 0, w: 4, h: 4, minW: 2, minH: 3 };
    }
    if (!prev) return base;
    return {
      ...base,
      ...prev,
      i: id,
      minW: base.minW,
      minH: base.minH,
    };
  });
}

export function readGridLayout(): DashboardGridLayoutItem[] | null {
  try {
    const raw = localStorage.getItem(GRID_LAYOUT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed as DashboardGridLayoutItem[];
  } catch {
    return null;
  }
}

export function writeGridLayout(layout: DashboardGridLayoutItem[]): void {
  try {
    localStorage.setItem(GRID_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* ignore */
  }
}
