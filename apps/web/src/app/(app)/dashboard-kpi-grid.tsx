"use client";

import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Check, GripVertical, RotateCcw, SlidersHorizontal, Star } from "lucide-react";

import { cn } from "@/lib/utils";

import {
  DEFAULT_KPI_HERO_ID,
  KPI_HIDDEN_KEY,
  KPI_HERO_KEY,
  notifyDashboardPrefsChanged,
  readString,
  readStringArray,
  writeString,
} from "./dashboard-featured-prefs";

const ORDER_STORAGE_KEY = "fabble.dashboard.kpiOrder";

export interface KpiCardEntry {
  id: string;
  label: string;
  node: ReactNode;
}

function writeStringArray(key: string, value: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota/availability errors */
  }
}

/** Apply a saved id order, appending any new cards the save doesn't know about. */
function applyOrder(cards: KpiCardEntry[], order: string[] | null): KpiCardEntry[] {
  if (!order || order.length === 0) return cards;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const ordered: KpiCardEntry[] = [];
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

/**
 * KPI tickets grid: hide/show, drag-to-reorder, and persist both to localStorage
 * so each browser keeps the owner's preferred layout.
 */
export function CustomizableKpiGrid({ cards }: { cards: KpiCardEntry[] }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [order, setOrder] = useState<string[] | null>(null);
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [dragEnabledFor, setDragEnabledFor] = useState<string | null>(null);
  const [heroKpiId, setHeroKpiId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
    setHidden(new Set(readStringArray(KPI_HIDDEN_KEY) ?? []));
    setOrder(readStringArray(ORDER_STORAGE_KEY));
    setHeroKpiId(readString(KPI_HERO_KEY));
  }, []);

  useEffect(() => {
    function onPrefsChange() {
      setHeroKpiId(readString(KPI_HERO_KEY));
      setHidden(new Set(readStringArray(KPI_HIDDEN_KEY) ?? []));
    }
    window.addEventListener("fabble:dashboard-prefs-changed", onPrefsChange);
    return () => window.removeEventListener("fabble:dashboard-prefs-changed", onPrefsChange);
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

  const heroKpi = useMemo(() => {
    if (!mounted) return null;
    const candidates = orderedCards.filter((card) => !hidden.has(card.id));
    const preferred = heroKpiId ?? DEFAULT_KPI_HERO_ID;
    return candidates.find((card) => card.id === preferred) ?? candidates[0] ?? null;
  }, [mounted, orderedCards, hidden, heroKpiId]);

  const visible = mounted
    ? orderedCards.filter((card) => !hidden.has(card.id) && card.id !== heroKpi?.id)
    : cards;

  function setHeroKpi(id: string) {
    setHeroKpiId(id);
    writeString(KPI_HERO_KEY, id);
    notifyDashboardPrefsChanged();
  }

  function persistOrder(nextCards: KpiCardEntry[]) {
    const ids = nextCards.map((card) => card.id);
    setOrder(ids);
    writeStringArray(ORDER_STORAGE_KEY, ids);
  }

  function toggle(id: string) {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeStringArray(KPI_HIDDEN_KEY, [...next]);
      notifyDashboardPrefsChanged();
      return next;
    });
  }

  function resetLayout() {
    setHidden(new Set());
    setOrder(null);
    setHeroKpiId(null);
    try {
      localStorage.removeItem(KPI_HIDDEN_KEY);
      localStorage.removeItem(ORDER_STORAGE_KEY);
      localStorage.removeItem(KPI_HERO_KEY);
    } catch {
      /* ignore */
    }
    notifyDashboardPrefsChanged();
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
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Key metrics
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Drag the grip on any ticket to place it where you want — layout is saved on this device.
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
            <div className="absolute right-0 z-20 mt-2 w-60 rounded-lg border bg-popover p-1.5 shadow-lg">
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                Top row (beside performance chart)
              </p>
              {orderedCards.map((card) => {
                if (hidden.has(card.id)) return null;
                const isHero = heroKpi?.id === card.id;
                return (
                  <button
                    key={`hero-${card.id}`}
                    type="button"
                    onClick={() => setHeroKpi(card.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className="truncate">{card.label}</span>
                    <Star
                      className={cn(
                        "h-4 w-4 shrink-0",
                        isHero ? "fill-primary text-primary" : "text-muted-foreground",
                      )}
                    />
                  </button>
                );
              })}
              <div className="my-1 border-t" />
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Show metrics</p>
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

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
        {visible.map((card) => {
          const isDragging = draggingId === card.id;
          const isOver = overId === card.id && draggingId !== card.id;
          return (
            <div
              key={card.id}
              className={cn(
                "dash-item group relative h-full rounded-[0.75rem] transition-[opacity,box-shadow,transform]",
                isDragging && "opacity-40",
                isOver && "ring-2 ring-primary ring-offset-2 ring-offset-background",
              )}
              draggable={dragEnabledFor === card.id}
              onDragStart={(event) => onDragStart(event, card.id)}
              onDragOver={(event) => onDragOver(event, card.id)}
              onDrop={(event) => onDrop(event, card.id)}
              onDragEnd={onDragEnd}
              data-kpi-draggable={card.id}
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
              <div className={cn(dragEnabledFor === card.id && "pointer-events-none")}>{card.node}</div>
            </div>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          All metrics hidden — use “Customize” to add some back.
        </p>
      ) : null}
    </section>
  );
}
