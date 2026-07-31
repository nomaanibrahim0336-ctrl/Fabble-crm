export const KPI_HIDDEN_KEY = "fabble.dashboard.hiddenKpis";
export const KPI_HERO_KEY = "fabble.dashboard.kpiHero";
export const DEFAULT_KPI_HERO_ID = "Net sales (delivered)";

export const PERF_HIDDEN_KEY = "fabble.dashboard.hiddenPerformance";
export const SPOTLIGHT_KEY = "fabble.dashboard.performanceSpotlight";
export const DEFAULT_SPOTLIGHT_ID = "status-distribution";

export const DASHBOARD_PREFS_EVENT = "fabble:dashboard-prefs-changed";

export function notifyDashboardPrefsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(DASHBOARD_PREFS_EVENT));
}

export function readStringArray(key: string): string[] | null {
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

export function readString(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    return raw && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function writeString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}
