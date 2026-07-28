"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  ChevronDown,
  CircleUserRound,
  LogOut,
  Menu,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import type { Role } from "@fabble/shared";

import { CommandPalette } from "@/components/layout/command-palette";
import { NavControls } from "@/components/layout/nav-controls";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "U";
}

export function TopBar({
  appName,
  logoUrl,
  userName,
  role,
  onOpenNavigation,
}: {
  appName: string;
  logoUrl: string | null;
  userName: string;
  role: Role;
  onOpenNavigation: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [notificationsOpen, setNotificationsOpen] = React.useState(false);
  const [profileOpen, setProfileOpen] = React.useState(false);
  const profileRef = React.useRef<HTMLDivElement>(null);
  const notificationsRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((value) => !value);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  React.useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) setProfileOpen(false);
      if (notificationsRef.current && !notificationsRef.current.contains(event.target as Node)) {
        setNotificationsOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  async function logout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  const pageName =
    pathname === "/"
      ? "Dashboard"
      : pathname
          .split("/")
          .filter(Boolean)
          .slice(-1)[0]
          ?.replace(/-/g, " ")
          .replace(/\b\w/g, (character) => character.toUpperCase()) ?? "Workspace";

  return (
    <>
      <header className="top-bar relative z-40 flex h-14 shrink-0 items-center border-b bg-card/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-card/90 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:w-[252px] lg:flex-none">
          <button
            type="button"
            onClick={onOpenNavigation}
            aria-label="Open navigation"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <Link href="/" className="flex min-w-0 shrink items-center gap-2.5">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoUrl} alt="" className="h-8 w-8 shrink-0 rounded-lg object-contain" />
            ) : (
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground shadow-sm">
                {appName.charAt(0).toUpperCase()}
              </span>
            )}
            <span className="hidden min-w-0 sm:block">
              <span className="block truncate text-sm font-semibold leading-4 text-foreground">{appName}</span>
              <span className="block truncate text-[10px] leading-4 text-muted-foreground">{pageName}</span>
            </span>
          </Link>
          <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1 lg:ml-0 lg:pl-1">
            <NavControls />
            <ThemeToggle />
            <div className="relative" ref={notificationsRef}>
              <button
                type="button"
                onClick={() => {
                  setNotificationsOpen((value) => !value);
                  setProfileOpen(false);
                }}
                aria-label="Notifications"
                aria-expanded={notificationsOpen}
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Bell className="h-4 w-4" />
                <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-primary ring-2 ring-card" />
              </button>
              {notificationsOpen ? (
                <div className="absolute left-0 top-11 z-50 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border bg-popover shadow-xl sm:left-auto sm:right-0">
                  <div className="flex items-center justify-between border-b px-4 py-3">
                    <div>
                      <p className="text-sm font-semibold">Notifications</p>
                      <p className="text-xs text-muted-foreground">Workspace activity and alerts</p>
                    </div>
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">Live</span>
                  </div>
                  <div className="p-2">
                    <Link
                      href="/"
                      onClick={() => setNotificationsOpen(false)}
                      className="flex gap-3 rounded-lg p-3 hover:bg-muted"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Sparkles className="h-4 w-4" />
                      </span>
                      <span>
                        <span className="block text-sm font-medium">Command queue is ready</span>
                        <span className="block text-xs leading-relaxed text-muted-foreground">
                          Review live fulfilment, inbox and stock priorities from your dashboard.
                        </span>
                      </span>
                    </Link>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex flex-1 justify-center px-2 sm:px-6">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="group flex h-9 w-full max-w-xl items-center gap-2 rounded-lg border bg-background/80 px-3 text-left text-sm text-muted-foreground shadow-[0_1px_0_rgba(0,0,0,0.03)] transition-colors hover:border-primary/30 hover:bg-background"
          >
            <Search className="h-4 w-4 shrink-0 transition-colors group-hover:text-primary" />
            <span className="min-w-0 flex-1 truncate">Search or jump to…</span>
            <kbd className="hidden rounded border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline-flex">
              {typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl"} K
            </kbd>
          </button>
        </div>

        <div className="flex items-center justify-end gap-1 lg:w-[252px]">
          <div className="relative" ref={profileRef}>
            <button
              type="button"
              onClick={() => {
                setProfileOpen((value) => !value);
                setNotificationsOpen(false);
              }}
              aria-expanded={profileOpen}
              className={cn(
                "ml-1 flex h-9 items-center gap-2 rounded-lg border bg-background px-1.5 pr-2 transition-colors hover:bg-muted",
                profileOpen && "bg-muted",
              )}
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary/10 text-[10px] font-bold text-primary">
                {initials(userName)}
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
            {profileOpen ? (
              <div className="absolute right-0 top-11 w-60 overflow-hidden rounded-xl border bg-popover shadow-xl">
                <div className="border-b px-4 py-3">
                  <p className="truncate text-sm font-semibold">{userName}</p>
                  <p className="mt-0.5 text-xs capitalize text-muted-foreground">{role} account</p>
                </div>
                <div className="p-1.5">
                  <Link
                    href="/settings"
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted"
                  >
                    <Settings className="h-4 w-4 text-muted-foreground" />
                    Workspace settings
                  </Link>
                  <Link
                    href="/settings/branding"
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted"
                  >
                    <CircleUserRound className="h-4 w-4 text-muted-foreground" />
                    Appearance
                  </Link>
                  <button
                    type="button"
                    onClick={logout}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-destructive hover:bg-destructive/10"
                  >
                    <LogOut className="h-4 w-4" />
                    Log out
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </>
  );
}
