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

import { Badge } from "@/components/ui/badge";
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

const navItems: NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/orders", label: "Orders", icon: ShoppingCart },
  { href: "/customers", label: "Customers", icon: Users },
  { href: "/inventory", label: "Inventory", icon: Boxes },
  { href: "/inbox", label: "Inbox", icon: Inbox },
  { href: "/ads", label: "Meta Ads", icon: Megaphone },
  { href: "/courier", label: "Courier", icon: Truck },
  { href: "/automations", label: "Automations", icon: Workflow },
  // Settings hosts integrations + team management — owner only.
  {
    href: "/settings",
    label: "Settings",
    icon: Settings,
    capability: "integrations.manage",
  },
];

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
        "app-sidebar relative flex h-screen shrink-0 flex-col border-r bg-card text-foreground transition-[width] duration-200 ease-in-out",
        collapsed ? "w-[72px]" : "w-60",
        className,
      )}
    >
      <div className={cn("flex h-14 items-center gap-2 border-b px-4", collapsed && "justify-center px-2")}>
        <Link href="/" className={cn("flex min-w-0 items-center gap-2 overflow-hidden", collapsed && "justify-center")}>
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt={appName} className="h-8 w-8 shrink-0 object-contain" />
          ) : (
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
              {appName.charAt(0).toUpperCase()}
            </span>
          )}
          {!collapsed && <span className="truncate font-display text-lg font-bold tracking-tight">{appName}</span>}
        </Link>
      </div>
      <nav className={cn("flex-1 space-y-1 overflow-y-auto p-2", collapsed && "px-2")}>
        {navItems
          .filter(({ capability }) => !capability || can(role, capability))
          .map(({ href, label, icon: Icon }) => {
            const isActive =
              href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                onClick={onNavigate}
                title={collapsed ? label : undefined}
                className={cn(
                  "nav-link flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium",
                  collapsed && "justify-center px-0",
                  isActive
                    ? "nav-link-active"
                    : "text-muted-foreground",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && label}
              </Link>
            );
          })}
      </nav>
      <div className={cn("space-y-2 border-t p-4", collapsed && "px-2")}>
        {!collapsed ? (
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium" title={userName}>
              {userName}
            </span>
            <Badge variant="secondary" className="shrink-0 capitalize">
              {role}
            </Badge>
          </div>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          className={cn("w-full gap-2", collapsed ? "justify-center px-0" : "justify-start")}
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
          className="absolute -right-3 top-16 z-10 flex h-6 w-6 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
        </button>
      ) : null}
    </aside>
  );
}
