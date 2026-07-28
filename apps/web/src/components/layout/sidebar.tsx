"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  ShoppingCart,
  Users,
  Boxes,
  Inbox,
  Megaphone,
  Truck,
  Workflow,
  Settings,
  LogOut,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { can, type Capability, type Role } from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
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
      { href: "/", label: "Dashboard", icon: LayoutDashboard },
      { href: "/orders", label: "Orders", icon: ShoppingCart },
      { href: "/customers", label: "Customers", icon: Users },
      { href: "/inventory", label: "Inventory", icon: Boxes },
    ],
  },
  {
    label: "Engagement",
    items: [
      { href: "/inbox", label: "Inbox", icon: Inbox },
      { href: "/ads", label: "Meta Ads", icon: Megaphone },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/courier", label: "Courier", icon: Truck },
      { href: "/automations", label: "Automations", icon: Workflow },
    ],
  },
];

const SETTINGS_ITEM: NavItem = {
  href: "/settings",
  label: "Settings",
  icon: Settings,
  capability: "integrations.manage",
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
      className={cn(
        "app-sidebar relative flex shrink-0 flex-col border-r bg-card text-foreground transition-[width] duration-200 ease-in-out",
        desktopUnderTopBar ? "h-[calc(100vh-3.5rem)]" : "h-screen",
        collapsed ? "w-16" : "w-60",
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

      <nav className={cn("flex-1 overflow-y-auto px-2 py-3", collapsed && "px-2")}>
        {NAV_SECTIONS.map((section, sectionIndex) => (
          <div
            key={section.label}
            className={cn(sectionIndex > 0 && "mt-4 border-t border-white/[0.06] pt-3")}
          >
            {!collapsed ? (
              <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/70">
                {section.label}
              </p>
            ) : null}
            <div className="space-y-0.5">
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
                        "nav-link group flex h-9 items-center gap-3 rounded-lg px-3 text-sm font-medium",
                        collapsed && "justify-center px-0",
                        isActive ? "nav-link-active" : "text-muted-foreground",
                      )}
                    >
                      <Icon className="h-[18px] w-[18px] shrink-0" />
                      {!collapsed ? <span className="truncate">{label}</span> : null}
                    </Link>
                  );
                })}
            </div>
          </div>
        ))}
      </nav>

      <div className={cn("space-y-2 border-t border-white/[0.06] p-3", collapsed && "px-2")}>
        {(!SETTINGS_ITEM.capability || can(role, SETTINGS_ITEM.capability)) ? (
          <Link
            href={SETTINGS_ITEM.href}
            onClick={onNavigate}
            title={collapsed ? SETTINGS_ITEM.label : undefined}
            className={cn(
              "nav-link flex h-9 items-center gap-3 rounded-lg px-3 text-sm font-medium",
              collapsed && "justify-center px-0",
              pathname.startsWith(SETTINGS_ITEM.href) ? "nav-link-active" : "text-muted-foreground",
            )}
          >
            <Settings className="h-[18px] w-[18px] shrink-0" />
            {!collapsed ? SETTINGS_ITEM.label : null}
          </Link>
        ) : null}
        {!collapsed ? (
          <div className="flex items-center gap-2 rounded-lg bg-white/[0.035] px-3 py-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/[0.08] text-[10px] font-bold">
              {userName.charAt(0).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium" title={userName}>{userName}</p>
              <p className="text-[10px] capitalize text-muted-foreground">{role}</p>
            </div>
          </div>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "w-full gap-2 text-muted-foreground hover:bg-white/[0.06] hover:text-foreground",
            collapsed ? "justify-center px-0" : "justify-start",
          )}
          onClick={handleLogout}
          title="Log out"
        >
          <LogOut className="h-4 w-4" />
          {!collapsed && "Log out"}
        </Button>
      </div>

      {collapsible ? (
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="absolute -right-3 top-4 z-10 flex h-6 w-6 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
        </button>
      ) : null}
    </aside>
  );
}
