"use client";

import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Check, GripVertical, RotateCcw, SlidersHorizontal } from "lucide-react";

import { CartoonIcon, type CartoonIconName } from "@/components/ui/cartoon-icon";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

import { DASHBOARD_TILE_CARD_CLASS } from "./dashboard-tile-grid";

const HIDDEN_STORAGE_KEY = "fabble.dashboard.hiddenPerformance";
const ORDER_STORAGE_KEY = "fabble.dashboard.performanceOrder";

export type PerformanceAccent = "sales" | "fulfillment" | "support" | "marketing" | "critical";
export type PerformanceSpan = "wide" | "normal" | "full";

export interface PerformanceCardEntry {
  id: string;
  label: string;
  description: string;
  accent: PerformanceAccent;
  mark: string;
  icon: CartoonIconName;
  watermark: string;
  span: PerformanceSpan;
  badge?: ReactNode;
  node: ReactNode;
}

const ACCENT_CHIP: Record<PerformanceAccent, string> = {
  sales: "kpi-icon-sales",
  fulfillment: "kpi-icon-fulfillment",
  support: "kpi-icon-support",
  marketing: "kpi-icon-marketing",
  critical: "kpi-icon-critical",
};

const SPAN_CLASS: Record<PerformanceSpan, string> = {
  normal: "sm:col-span-1 xl:col-span-1",
  wide: "sm:col-span-2 xl:col-span-2",
  full: "sm:col-span-2 xl:col-span-3",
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

function applyOrder(cards: PerformanceCardEntry[], order: string[] | null): PerformanceCardEntry[] {
  if (!order || order.length === 0) return cards;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const ordered: PerformanceCardEntry[] = [];
  for (const id of order) {
    const card = byId.get(id);
    if (card) {
      ordered.push(card);
      byId.delete(id);
    }
  }
  for (const card of cards) {
    if (byId.has(card.id)) ordered.push(card);
  }
  return ordered;
}

function moveItem<T extends { id: string }>(items: T[], fromId: string, toId: string): T[] {
  if (fromId === toId) return items;
  const fromIndex = items.findIndex((item) => item.id === fromId);
  const toIndex = items.findIndex((item) => item.id === toId);
  if (fromIndex < 0 || toIndex < 0) return items;
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return items;
  next.splice(toIndex, 0, moved);
  return next;
}

function PerformanceChartShell({ card }: { card: PerformanceCardEntry }) {
  return (
    <Card className={cn("stat-card", DASHBOARD_TILE_CARD_CLASS)} data-accent={card.accent}>
      <span className="stat-card-watermark" aria-hidden="true">
        {card.watermark}
      </span>
      <CardHeader className="stat-card-body space-y-2 p-4 pb-2 pt-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <span className="stat-card-mark">{card.mark}</span>
            <CardDescription className="stat-card-label line-clamp-2 text-sm font-semibold normal-case tracking-normal text-foreground">
              {card.label}
            </CardDescription>
            <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">{card.description}</p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            {card.badge ? card.badge : null}
            <span className={cn("flex shrink-0 items-center justify-center", ACCENT_CHIP[card.accent])}>
              <CartoonIcon name={card.icon} size={16} />
            </span>
          </div>
        </div>
      </CardHeader>
      <CardContent className="stat-card-body flex flex-1 flex-col px-4 pb-4 pt-0">
        <div className="performance-chart-well flex min-h-[10rem] flex-1 flex-col justify-center rounded-md border border-border/60 bg-muted/10 p-2">
          {card.node}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Performance trend tiles: compact framed cards with hide/show, drag reorder,
 * and localStorage persistence (mirrors the KPI grid UX).
 */
export function CustomizablePerformanceGrid({
  cards,
  rangeHint,
}: {
  cards: PerformanceCardEntry[];
  rangeHint: string;
}) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [order, setOrder] = useState<string[] | null>(null);
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [dragEnabledFor, setDragEnabledFor] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
    setHidden(new Set(readStringArray(HIDDEN_STORAGE_KEY) ?? []));
    setOrder(readStringArray(ORDER_STORAGE_KEY));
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
    function clearDragArm() {
      setDragEnabledFor((current) => (draggingId ? current : null));
    }
    window.addEventListener("mouseup", clearDragArm);
    window.addEventListener("touchend", clearDragArm);
    return () => {
      window.removeEventListener("mouseup", clearDragArm);
      window.removeEventListener("touchend", clearDragArm);
    };
  }, [draggingId]);

  const orderedCards = useMemo(() => applyOrder(cards, order), [cards, order]);

  const visible = mounted ? orderedCards.filter((card) => !hidden.has(card.id)) : cards;

  function persistOrder(nextCards: PerformanceCardEntry[]) {
    const ids = nextCards.map((card) => card.id);
    setOrder(ids);
    writeStringArray(ORDER_STORAGE_KEY, ids);
  }

  function toggle(id: string) {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeStringArray(HIDDEN_STORAGE_KEY, [...next]);
      return next;
    });
  }

  function resetLayout() {
    setHidden(new Set());
    setOrder(null);
    try {
      localStorage.removeItem(HIDDEN_STORAGE_KEY);
      localStorage.removeItem(ORDER_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setOpen(false);
  }

  function onDragStart(event: DragEvent<HTMLDivElement>, id: string) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
    setDraggingId(id);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>, id: string) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (overId !== id) setOverId(id);
  }

  function onDrop(event: DragEvent<HTMLDivElement>, targetId: string) {
    event.preventDefault();
    const fromId = event.dataTransfer.getData("text/plain") || draggingId;
    setOverId(null);
    setDraggingId(null);
    setDragEnabledFor(null);
    if (!fromId) return;
    const next = moveItem(orderedCards, fromId, targetId);
    persistOrder(next);
  }

  function onDragEnd() {
    setDraggingId(null);
    setOverId(null);
    setDragEnabledFor(null);
  }

  return (
    <section className="dash-item space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Performance</h2>
          <p className="text-[11px] text-muted-foreground">
            Trends for {rangeHint.toLowerCase()} · drag grips to rearrange · saved on this device
          </p>
        </div>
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
            <div className="absolute right-0 z-20 mt-2 w-64 rounded-lg border bg-popover p-1.5 shadow-lg">
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Show on dashboard</p>
              {orderedCards.map((card) => {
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
              <div className="my-1 border-t" />
              <button
                type="button"
                onClick={resetLayout}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset order &amp; visibility
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {visible.map((card) => {
          const isDragging = draggingId === card.id;
          const isOver = overId === card.id && draggingId !== card.id;
          return (
            <div
              key={card.id}
              className={cn(
                "dash-item group relative h-full min-h-0 rounded-[0.75rem] transition-[opacity,box-shadow,transform]",
                SPAN_CLASS[card.span],
                isDragging && "opacity-40",
                isOver && "ring-2 ring-primary ring-offset-2 ring-offset-background",
              )}
              draggable={dragEnabledFor === card.id}
              onDragStart={(event) => onDragStart(event, card.id)}
              onDragOver={(event) => onDragOver(event, card.id)}
              onDrop={(event) => onDrop(event, card.id)}
              onDragEnd={onDragEnd}
            >
              <button
                type="button"
                aria-label={`Drag to reposition ${card.label}`}
                title="Drag to reposition"
                className={cn(
                  "absolute left-2 top-2 z-10 inline-flex h-7 w-7 cursor-grab items-center justify-center rounded-md border border-border bg-card text-muted-foreground shadow-sm",
                  "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100",
                  "active:cursor-grabbing",
                )}
                onMouseDown={() => setDragEnabledFor(card.id)}
                onTouchStart={() => setDragEnabledFor(card.id)}
                onMouseUp={() => {
                  if (!draggingId) setDragEnabledFor(null);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  const ids = visible.map((item) => item.id);
                  const index = ids.indexOf(card.id);
                  if (index < 0) return;
                  const targetIndex = event.key === "ArrowLeft" ? index - 1 : index + 1;
                  const targetId = ids[targetIndex];
                  if (!targetId) return;
                  persistOrder(moveItem(orderedCards, card.id, targetId));
                }}
              >
                <GripVertical className="h-4 w-4" />
              </button>
              <div className={cn(dragEnabledFor === card.id && "pointer-events-none")}>
                <PerformanceChartShell card={card} />
              </div>
            </div>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          All performance charts hidden — use “Customize” to bring them back.
        </p>
      ) : null}
    </section>
  );
}
