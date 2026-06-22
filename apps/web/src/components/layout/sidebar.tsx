"use client";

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
} from "lucide-react";
import { can, type Capability, type Role } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ui/theme-toggle";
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
}

export function Sidebar({ userName, role, appName, logoUrl, className, onNavigate }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  return (
    <aside className={cn("flex h-screen w-60 shrink-0 flex-col border-r bg-card", className)}>
      <div className="flex h-14 items-center border-b px-4">
        <Link href="/" className="flex items-center gap-2 overflow-hidden">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt={appName} className="h-8 w-auto max-w-[180px] object-contain" />
          ) : (
            <span className="truncate text-lg font-semibold tracking-tight">{appName}</span>
          )}
        </Link>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto p-2">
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
                className={cn(
                  "nav-link flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium",
                  isActive
                    ? "nav-link-active"
                    : "text-muted-foreground",
                )}
              >
                <Icon className="h-4 w-4" />
                {label}
              </Link>
            );
          })}
      </nav>
      <div className="space-y-2 border-t p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium" title={userName}>
            {userName}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Badge variant="secondary" className="capitalize">
              {role}
            </Badge>
            <ThemeToggle />
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start gap-2"
          onClick={handleLogout}
        >
          <LogOut className="h-4 w-4" />
          Log out
        </Button>
      </div>
    </aside>
  );
}
