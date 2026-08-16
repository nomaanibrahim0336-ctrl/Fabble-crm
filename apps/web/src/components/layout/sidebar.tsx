"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowsClockwiseIcon,
  CaretLeftIcon,
  CaretRightIcon,
  ChatCircleDotsIcon,
  CubeIcon,
  CurrencyDollarIcon,
  GearSixIcon,
  MegaphoneSimpleIcon,
  ShoppingCartSimpleIcon,
  SignOutIcon,
  SquaresFourIcon,
  TruckIcon,
  UsersThreeIcon,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import { can, type Capability, type Role } from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  icon: PhosphorIcon;
  /** When set, the entry is hidden from roles lacking this capability (UI = enforcement layer 3). */
  capability?: Capability;
}

interface NavSection {
  label: string;
  items: NavItem[];
}

const NAV_SECTIONS: NavSection[] = [
  {
    label: "Workspace",
    items: [
      { href: "/", label: "Dashboard", icon: SquaresFourIcon },
      { href: "/orders", label: "Orders", icon: ShoppingCartSimpleIcon },
      { href: "/customers", label: "Customers", icon: UsersThreeIcon },
      { href: "/inventory", label: "Inventory", icon: CubeIcon },
    ],
  },
  {
    label: "Engagement",
    items: [
      { href: "/inbox", label: "Inbox", icon: ChatCircleDotsIcon },
      { href: "/ads", label: "Meta Ads", icon: MegaphoneSimpleIcon },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/courier", label: "Courier", icon: TruckIcon },
      { href: "/automations", label: "Automations", icon: ArrowsClockwiseIcon },
      { href: "/accounting", label: "Accounting", icon: CurrencyDollarIcon },
    ],
  },
];

const SETTINGS_ITEM: NavItem = {
  href: "/settings",
  label: "Settings",
  icon: GearSixIcon,
  // Every role has at least one settings sub-page it can use (e.g. an agent
  // can reach Canned Responses via `inbox.send`, a viewer can reach
  // Automation Activity via plain `view`) — gating the link itself on the
  // owner-only integrations.manage capability hid the whole hub from
  // managers/agents even for pages they're authorized to use. The hub page
  // itself now filters its cards to what the current role can actually
  // open (see (app)/settings/page.tsx), so showing the link to everyone
  // just makes an already-real capability discoverable.
  capability: "view",
};

interface SidebarProps {
  userName: string;
  role: Role;
  appName: string;
  logoUrl: string | null;
  className?: string;
  /** Called when a nav link is clicked — used to close the mobile drawer. */
  onNavigate?: () => void;
  /**
   * Shows the collapse/expand toggle and persists the collapsed width.
   * Only meaningful for the persistent desktop rail — the mobile overlay
   * drawer already collapses entirely behind the hamburger, so it omits
   * this prop.
   */
  collapsible?: boolean;
  /** Desktop rail sits below the persistent 56px top bar. */
  desktopUnderTopBar?: boolean;
}

const SIDEBAR_COLLAPSED_KEY = "fabble_sidebar_collapsed";

function sidebarDisplayName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.includes("@")) return trimmed;
  const local = trimmed.split("@")[0]?.replace(/\./g, " ").trim();
  return local ? local : trimmed;
}

export function Sidebar({
  userName,
  role,
  appName,
  logoUrl,
  className,
  onNavigate,
  collapsible = false,
  desktopUnderTopBar = false,
}: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = React.useState(false);

  React.useEffect(() => {
    if (!collapsible) return;
    setCollapsed(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1");
  }, [collapsible]);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
  }

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  return (
    <aside
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "app-sidebar relative flex shrink-0 flex-col overflow-hidden border-r border-border bg-card text-foreground transition-[width] duration-200 ease-in-out",
        desktopUnderTopBar ? "h-full min-h-0 self-stretch" : "h-full max-h-full",
        collapsed ? "w-[60px]" : "w-[252px]",
        className,
      )}
    >
      {!desktopUnderTopBar ? (
        <div className={cn("flex h-14 items-center gap-2 border-b px-4", collapsed && "justify-center px-2")}>
          <Link href="/" className={cn("flex min-w-0 items-center gap-2 overflow-hidden", collapsed && "justify-center")}>
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoUrl} alt={appName} className="h-8 w-8 shrink-0 rounded-lg object-contain" />
            ) : (
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
                {appName.charAt(0).toUpperCase()}
              </span>
            )}
            {!collapsed && <span className="truncate text-base font-semibold tracking-tight">{appName}</span>}
          </Link>
        </div>
      ) : null}

      <nav className={cn("relative z-[1] flex-1 overflow-y-auto px-2.5 py-4", collapsed && "px-2")}>
        {NAV_SECTIONS.map((section, sectionIndex) => (
          <div
            key={section.label}
            className={cn(sectionIndex > 0 && "mt-4 border-t border-border pt-3")}
          >
            {!collapsed ? (
              <p className="sidebar-section-label mb-2 px-3 text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                {section.label}
              </p>
            ) : null}
            <div className="space-y-1">
              {section.items
                .filter(({ capability }) => !capability || can(role, capability))
                .map(({ href, label, icon: Icon }) => {
                  const isActive = href === "/" ? pathname === "/" : pathname.startsWith(href);
                  return (
                    <Link
                      key={href}
                      href={href}
                      onClick={onNavigate}
                      title={collapsed ? label : undefined}
                      aria-label={collapsed ? label : undefined}
                      className={cn(
                        "nav-link group flex h-10 items-center gap-2.5 rounded-[0.75rem] px-2.5 text-sm",
                        collapsed && "justify-center px-0",
                        isActive
                          ? "nav-link-active text-foreground font-semibold"
                          : "font-medium text-muted-foreground",
                      )}
                    >
                      <span className="sidebar-nav-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
                        <Icon
                          size={18}
                          weight={isActive ? "duotone" : "regular"}
                          className="sidebar-nav-glyph"
                        />
                      </span>
                      {!collapsed ? <span className="truncate">{label}</span> : null}
                    </Link>
                  );
                })}
            </div>
          </div>
        ))}
      </nav>

      <div className={cn("relative z-[1] space-y-2 border-t border-border p-3", collapsed && "px-2")}>
        {(!SETTINGS_ITEM.capability || can(role, SETTINGS_ITEM.capability)) ? (
          <Link
            href={SETTINGS_ITEM.href}
            onClick={onNavigate}
            title={collapsed ? SETTINGS_ITEM.label : undefined}
            className={cn(
              "nav-link flex h-10 items-center gap-2.5 rounded-[0.75rem] px-2.5 text-sm",
              collapsed && "justify-center px-0",
              pathname.startsWith(SETTINGS_ITEM.href)
                ? "nav-link-active text-foreground font-semibold"
                : "font-medium text-muted-foreground",
            )}
          >
            <span className="sidebar-nav-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
              <GearSixIcon size={18} weight={pathname.startsWith(SETTINGS_ITEM.href) ? "duotone" : "regular"} />
            </span>
            {!collapsed ? SETTINGS_ITEM.label : null}
          </Link>
        ) : null}
        {!collapsed ? (
          <div className="sidebar-account flex items-center gap-2.5 rounded-[0.75rem] border border-border bg-muted/30 px-2.5 py-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-[11px] font-bold text-foreground ring-1 ring-border">
              {sidebarDisplayName(userName).charAt(0).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-foreground" title={userName}>
                {sidebarDisplayName(userName)}
              </p>
              <p className="text-[10px] capitalize text-muted-foreground">{role}</p>
            </div>
          </div>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "sidebar-logout-btn h-9 w-full gap-2 rounded-[0.75rem] border border-border text-muted-foreground hover:bg-muted hover:text-foreground",
            collapsed ? "justify-center px-0" : "justify-start",
          )}
          onClick={handleLogout}
          title="Log out"
        >
          <SignOutIcon size={17} weight="bold" />
          {!collapsed && "Log out"}
        </Button>
      </div>

      {collapsible ? (
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="sidebar-collapse-toggle absolute -right-4 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border-2 text-white shadow-lg transition-all hover:scale-105 active:scale-100"
        >
          {collapsed ? <CaretRightIcon size={16} weight="bold" /> : <CaretLeftIcon size={16} weight="bold" />}
        </button>
      ) : null}
    </aside>
  );
}
