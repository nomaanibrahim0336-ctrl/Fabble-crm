import { cn } from "@/lib/utils";

/** Match command-queue card footprint in the 3-column dashboard grid (~280px). */
export const DASHBOARD_TILE_CARD_CLASS = "dashboard-tile-card flex h-full min-h-[17.5rem] flex-col";

/** Chart plot height inside performance tiles (aligned with queue body min-height). */
export const DASHBOARD_COMPACT_CHART_HEIGHT = 160;

/**
 * Dashboard tile grids: up to 3 equal columns on large screens (6 tiles → 2 rows).
 * When Customize hides tiles, column count tightens so the row fills evenly.
 */
export function dashboardTileGridClass(visibleCount: number): string {
  if (visibleCount <= 0) {
    return "grid gap-4";
  }
  if (visibleCount === 1) {
    return cn("grid gap-4 grid-cols-1", "lg:max-w-md");
  }
  if (visibleCount === 2) {
    return "grid gap-4 grid-cols-1 sm:grid-cols-2";
  }
  if (visibleCount === 4) {
    return "grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-2";
  }
  return "grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3";
}
