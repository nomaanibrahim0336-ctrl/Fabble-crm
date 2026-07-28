"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Boxes,
  Cable,
  Headphones,
  LayoutDashboard,
  Megaphone,
  MessageSquareText,
  PackagePlus,
  Palette,
  Search,
  Settings,
  ShoppingCart,
  Truck,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

interface CommandItem {
  label: string;
  description: string;
  href: string;
  group: "Navigate" | "Quick actions" | "Settings";
  icon: LucideIcon;
  keywords?: string;
}

const COMMANDS: CommandItem[] = [
  { label: "Dashboard", description: "Business pulse and command queue", href: "/", group: "Navigate", icon: LayoutDashboard },
  { label: "Orders", description: "Review and fulfil customer orders", href: "/orders", group: "Navigate", icon: ShoppingCart },
  { label: "Customers", description: "Customer profiles and history", href: "/customers", group: "Navigate", icon: Users },
  { label: "Inventory", description: "Products, variants and stock", href: "/inventory", group: "Navigate", icon: Boxes },
  { label: "Inbox", description: "Conversations across all channels", href: "/inbox", group: "Navigate", icon: Headphones },
  { label: "Meta Ads", description: "Campaign performance and spend", href: "/ads", group: "Navigate", icon: Megaphone },
  { label: "Courier", description: "Shipments, airway bills, load sheets", href: "/courier?tab=loadsheets", group: "Navigate", icon: Truck },
  { label: "Automations", description: "Rules and workflow automation", href: "/automations", group: "Navigate", icon: Workflow },
  { label: "Create order", description: "Start a new manual order", href: "/orders/new", group: "Quick actions", icon: PackagePlus, keywords: "new sale" },
  { label: "Open conversations", description: "Jump to active customer conversations", href: "/inbox?status=open", group: "Quick actions", icon: MessageSquareText },
  { label: "Branding & appearance", description: "Theme, logo and workspace identity", href: "/settings/branding", group: "Settings", icon: Palette },
  { label: "Integrations", description: "Storefront, courier and channel connections", href: "/settings/integrations", group: "Settings", icon: Cable },
  { label: "All settings", description: "Workspace configuration", href: "/settings", group: "Settings", icon: Settings },
];

const GROUPS: CommandItem["group"][] = ["Navigate", "Quick actions", "Settings"];

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);

  const results = React.useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return COMMANDS;
    return COMMANDS.filter((item) =>
      `${item.label} ${item.description} ${item.keywords ?? ""}`.toLowerCase().includes(normalized),
    );
  }, [query]);

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  React.useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  function select(item: CommandItem) {
    onOpenChange(false);
    router.push(item.href);
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center px-4 pt-[10vh] sm:pt-[14vh]">
      <button
        type="button"
        aria-label="Close command palette"
        className="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
        onClick={() => onOpenChange(false)}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search and navigation"
        className="relative w-full max-w-2xl overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-[0_24px_80px_rgba(0,0,0,0.24)]"
        onKeyDown={(event) => {
          if (event.key === "Escape") onOpenChange(false);
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((value) => Math.min(results.length - 1, value + 1));
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((value) => Math.max(0, value - 1));
          }
          if (event.key === "Enter" && results[activeIndex]) {
            event.preventDefault();
            select(results[activeIndex]);
          }
        }}
      >
        <div className="flex items-center gap-3 border-b px-4">
          <Search className="h-5 w-5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pages, customers, orders and actions…"
            className="h-14 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded border bg-muted px-2 py-1 text-[10px] font-medium text-muted-foreground">ESC</kbd>
        </div>

        <div className="max-h-[min(520px,65vh)] overflow-y-auto p-2">
          {results.length === 0 ? (
            <div className="flex min-h-40 flex-col items-center justify-center gap-2 text-center">
              <Search className="h-6 w-6 text-muted-foreground" />
              <p className="text-sm font-medium">No results found</p>
              <p className="text-xs text-muted-foreground">Try a page name or action.</p>
            </div>
          ) : (
            GROUPS.map((group) => {
              const items = results.filter((item) => item.group === group);
              if (items.length === 0) return null;
              return (
                <div key={group} className="mb-2 last:mb-0">
                  <p className="px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                    {group}
                  </p>
                  {items.map((item) => {
                    const index = results.indexOf(item);
                    const Icon = item.icon;
                    return (
                      <button
                        key={`${group}-${item.href}`}
                        type="button"
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => select(item)}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors",
                          index === activeIndex ? "bg-accent text-accent-foreground" : "hover:bg-muted",
                        )}
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-card text-muted-foreground">
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{item.label}</span>
                          <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
                        </span>
                        <kbd className="hidden rounded border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground sm:block">
                          ↵
                        </kbd>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-between border-t bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
          <span>Navigate with ↑ ↓ · Open with Enter</span>
          <span>Fabble quick access</span>
        </div>
      </div>
    </div>
  );
}
