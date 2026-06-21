"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

export interface SlidingTab<T extends string> {
  key: T;
  label: string;
}

/**
 * Segmented tab bar with a gradient pill that glides between tabs. The active
 * indicator is positioned by measuring the active button, so tabs can be any
 * width and wrap onto multiple rows. Selection stays controlled by the parent
 * (here, URL-driven), so this is purely the visual "tab shift" layer.
 */
export function SlidingTabs<T extends string>({
  tabs,
  active,
  onSelect,
  className,
}: {
  tabs: readonly SlidingTab<T>[];
  active: T;
  onSelect: (key: T) => void;
  className?: string;
}) {
  const tabRefs = React.useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = React.useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );

  const measure = React.useCallback(() => {
    const el = tabRefs.current[active];
    if (!el) return;
    setIndicator({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
  }, [active]);

  React.useLayoutEffect(() => {
    measure();
  }, [measure, tabs]);

  React.useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  return (
    <div className={cn("relative inline-flex flex-wrap gap-1 rounded-xl border bg-muted/40 p-1", className)}>
      {indicator && (
        <span
          aria-hidden
          className="tab-indicator absolute rounded-lg"
          style={{ left: indicator.left, top: indicator.top, width: indicator.width, height: indicator.height }}
        />
      )}
      {tabs.map((t) => (
        <button
          key={t.key}
          ref={(el) => {
            tabRefs.current[t.key] = el;
          }}
          type="button"
          onClick={() => onSelect(t.key)}
          aria-pressed={active === t.key}
          className={cn(
            "relative z-10 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors duration-200",
            active === t.key ? "text-white" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
