"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, SlidersHorizontal } from "lucide-react";

import { cn } from "@/lib/utils";

const STORAGE_KEY = "fabble.dashboard.hiddenKpis";

export interface KpiCardEntry {
  id: string;
  label: string;
  node: ReactNode;
}

/**
 * Renders the KPI cards in a responsive grid with a "Customize" menu that lets
 * the owner hide/show individual metrics. The choice is persisted to
 * localStorage (per browser) — server-rendered cards stay visible until the
 * stored preferences load on mount, avoiding a hydration mismatch.
 */
export function CustomizableKpiGrid({ cards }: { cards: KpiCardEntry[] }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Load saved preferences after mount (server renders everything visible).
  useEffect(() => {
    setMounted(true);
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setHidden(new Set(JSON.parse(raw) as string[]));
    } catch {
      /* ignore malformed storage */
    }
  }, []);

  // Close the menu on an outside click while it's open.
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

  function toggle(id: string) {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
      } catch {
        /* ignore quota/availability errors */
      }
      return next;
    });
  }

  const visible = mounted ? cards.filter((card) => !hidden.has(card.id)) : cards;

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Key metrics
        </h2>
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            aria-expanded={open}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Customize
          </button>
          {open ? (
            <div className="absolute right-0 z-20 mt-2 w-56 rounded-lg border bg-popover p-1.5 shadow-lg">
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Show metrics</p>
              {cards.map((card) => {
                const isVisible = !hidden.has(card.id);
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => toggle(card.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className={cn(!isVisible && "text-muted-foreground")}>{card.label}</span>
                    <span
                      className={cn(
                        "flex h-4 w-4 items-center justify-center rounded border",
                        isVisible
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input",
                      )}
                    >
                      {isVisible ? <Check className="h-3 w-3" /> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
        {visible.map((card, index) => (
          <div key={card.id} className="dash-item h-full" style={{ animationDelay: `${60 + index * 40}ms` }}>
            {card.node}
          </div>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          All metrics hidden — use “Customize” to add some back.
        </p>
      ) : null}
    </section>
  );
}
