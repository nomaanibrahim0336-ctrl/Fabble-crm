"use client";

import * as React from "react";

/**
 * Resolved chart colors for the active document theme. Recharts SVG attrs do
 * not reliably resolve `hsl(var(--token))`, so we read computed CSS variables
 * after each theme switch (class / data-theme-variant on <html>).
 */
export interface ChartPalette {
  series1: string;
  series2: string;
  series3: string;
  series4: string;
  series5: string;
  grid: string;
  axis: string;
  cursor: string;
  previous: string;
  tooltipBg: string;
  tooltipFg: string;
  tooltipBorder: string;
  funnel: Record<string, string>;
}

function cssColor(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  const raw = styles.getPropertyValue(name).trim();
  if (!raw) return fallback;
  return raw.includes(" ") || raw.includes("%") ? `hsl(${raw})` : raw;
}

function readPalette(): ChartPalette {
  if (typeof window === "undefined") {
    return {
      series1: "hsl(217 91% 60%)",
      series2: "hsl(224 76% 48%)",
      series3: "hsl(262 83% 58%)",
      series4: "hsl(32 95% 52%)",
      series5: "hsl(152 60% 40%)",
      grid: "hsl(220 12% 83%)",
      axis: "hsl(220 9% 45%)",
      cursor: "hsl(220 9% 45%)",
      previous: "hsl(220 10% 55%)",
      tooltipBg: "hsl(220 15% 99%)",
      tooltipFg: "hsl(222 20% 16%)",
      tooltipBorder: "hsl(220 12% 83%)",
      funnel: {
        new: "hsl(215 16% 62%)",
        confirming: "hsl(215 14% 48%)",
        confirmed: "hsl(217 91% 60%)",
        packed: "hsl(239 84% 67%)",
        booked: "hsl(38 92% 50%)",
        in_transit: "hsl(24 95% 53%)",
        delivered: "hsl(152 60% 40%)",
      },
    };
  }

  const styles = getComputedStyle(document.documentElement);
  return {
    series1: cssColor(styles, "--chart-1", "hsl(217 91% 60%)"),
    series2: cssColor(styles, "--chart-2", "hsl(224 76% 48%)"),
    series3: cssColor(styles, "--chart-3", "hsl(262 83% 58%)"),
    series4: cssColor(styles, "--chart-4", "hsl(32 95% 52%)"),
    series5: cssColor(styles, "--chart-5", "hsl(152 60% 40%)"),
    grid: cssColor(styles, "--chart-grid", "hsl(220 12% 83%)"),
    axis: cssColor(styles, "--chart-axis", "hsl(220 9% 45%)"),
    cursor: cssColor(styles, "--chart-cursor", "hsl(220 9% 45%)"),
    previous: cssColor(styles, "--chart-previous", "hsl(220 10% 55%)"),
    tooltipBg: cssColor(styles, "--chart-tooltip-bg", "hsl(220 15% 99%)"),
    tooltipFg: cssColor(styles, "--chart-tooltip-fg", "hsl(222 20% 16%)"),
    tooltipBorder: cssColor(styles, "--chart-tooltip-border", "hsl(220 12% 83%)"),
    funnel: {
      new: cssColor(styles, "--chart-funnel-new", "hsl(215 16% 62%)"),
      confirming: cssColor(styles, "--chart-funnel-confirming", "hsl(215 14% 48%)"),
      confirmed: cssColor(styles, "--chart-funnel-confirmed", "hsl(217 91% 60%)"),
      packed: cssColor(styles, "--chart-funnel-packed", "hsl(239 84% 67%)"),
      booked: cssColor(styles, "--chart-funnel-booked", "hsl(38 92% 50%)"),
      in_transit: cssColor(styles, "--chart-funnel-transit", "hsl(24 95% 53%)"),
      delivered: cssColor(styles, "--chart-funnel-delivered", "hsl(152 60% 40%)"),
    },
  };
}

/** Live chart palette that updates whenever the document theme changes. */
export function useChartPalette(): ChartPalette {
  const [palette, setPalette] = React.useState<ChartPalette>(() => readPalette());

  React.useEffect(() => {
    const refresh = () => setPalette(readPalette());
    refresh();

    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme-variant", "style"],
    });

    window.addEventListener("storage", refresh);
    return () => {
      observer.disconnect();
      window.removeEventListener("storage", refresh);
    };
  }, []);

  return palette;
}

export function chartTooltipStyle(palette: ChartPalette): React.CSSProperties {
  return {
    borderRadius: 12,
    border: `1px solid ${palette.tooltipBorder}`,
    background: palette.tooltipBg,
    color: palette.tooltipFg,
    boxShadow: "0 12px 32px hsl(var(--foreground) / 0.12)",
  };
}
