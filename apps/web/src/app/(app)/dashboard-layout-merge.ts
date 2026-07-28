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

/** Default positions: spotlight on top, then KPI rows, performance, queue. */
export function buildDefaultGridLayout(widgetIds: string[]): DashboardGridLayoutItem[] {
  const layout: DashboardGridLayoutItem[] = [];
  let y = 0;

  if (widgetIds.includes(WIDGET_SPOTLIGHT)) {
    layout.push({
      i: WIDGET_SPOTLIGHT,
      x: 0,
      y: 0,
      w: GRID_COLS,
      h: 6,
      minW: 4,
      minH: 4,
    });
    y = 6;
  }

  const kpis = widgetIds.filter((id) => id.startsWith("kpi:"));
  kpis.forEach((id, index) => {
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
  if (kpis.length > 0) {
    y += Math.ceil(kpis.length / 3) * 4;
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
): DashboardGridLayoutItem[] {
  const defaults = buildDefaultGridLayout(widgetIds);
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
