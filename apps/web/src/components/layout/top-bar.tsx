"use client";

import * as React from "react";
import { createPortal } from "react-dom";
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
  const notificationsTriggerRef = React.useRef<HTMLButtonElement>(null);
  const notificationsPanelRef = React.useRef<HTMLDivElement>(null);
  const [notificationsAnchor, setNotificationsAnchor] = React.useState<{ top: number; left: number } | null>(
    null,
  );
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  function updateNotificationsAnchor() {
    const trigger = notificationsTriggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const panelWidth = Math.min(320, window.innerWidth - 16);
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - panelWidth - 8);
    setNotificationsAnchor({ top: rect.bottom + 8, left });
  }

  React.useEffect(() => {
    if (!notificationsOpen) {
      setNotificationsAnchor(null);
      return;
    }
    updateNotificationsAnchor();
    window.addEventListener("resize", updateNotificationsAnchor);
    window.addEventListener("scroll", updateNotificationsAnchor, true);
    return () => {
      window.removeEventListener("resize", updateNotificationsAnchor);
      window.removeEventListener("scroll", updateNotificationsAnchor, true);
    };
  }, [notificationsOpen]);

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
      const target = event.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) setProfileOpen(false);
      const inNotifications =
        notificationsRef.current?.contains(target) ||
        notificationsPanelRef.current?.contains(target);
      if (!inNotifications) setNotificationsOpen(false);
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
      <header className="top-bar relative z-40 flex h-14 shrink-0 items-center overflow-visible border-b border-border bg-card px-3 sm:px-4">
        <div className="flex min-w-0 max-lg:flex-1 items-center gap-2 overflow-visible lg:w-[252px] lg:shrink-0">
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
          <div className="ml-auto flex shrink-0 items-center gap-0.5 overflow-visible sm:gap-1">
            <NavControls />
            <ThemeToggle />
            <div className="relative overflow-visible" ref={notificationsRef}>
              <button
                ref={notificationsTriggerRef}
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
            </div>
          </div>
        </div>

        <div className="flex flex-1 justify-center px-2 sm:px-6">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="group top-bar-search flex h-9 w-full max-w-xl items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 text-left text-sm text-muted-foreground shadow-none transition-colors hover:border-primary/30 hover:bg-muted/60"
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
              {/* bg-primary/text-primary-foreground, not the bg-primary/10 tint used
                  elsewhere -- that tint fails WCAG AA color-contrast (ratio 4.12,
                  needs 4.5) against text-primary. This is the same solid pairing
                  Badge's default variant already uses. */}
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary text-[10px] font-bold text-primary-foreground">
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
      {mounted && notificationsOpen && notificationsAnchor
        ? createPortal(
            <div
              ref={notificationsPanelRef}
              role="dialog"
              aria-label="Notifications"
              className="top-bar-notifications-panel fixed z-[200] w-[min(20rem,calc(100vw-1rem))] rounded-xl border bg-popover text-popover-foreground shadow-xl sm:w-80"
              style={{ top: notificationsAnchor.top, left: notificationsAnchor.left }}
            >
              <div className="flex items-start justify-between gap-3 border-b px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold leading-snug text-foreground">Notifications</p>
                  <p className="text-xs leading-snug text-muted-foreground">Workspace activity and alerts</p>
                </div>
                <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-primary-foreground">
                  Live
                </span>
              </div>
              <div className="p-2">
                <Link
                  href="/"
                  onClick={() => setNotificationsOpen(false)}
                  className="flex gap-3 rounded-lg p-3 hover:bg-muted"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                    <Sparkles className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium leading-snug text-foreground">
                      Command queue is ready
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      Review live fulfilment, inbox and stock priorities from your dashboard.
                    </span>
                  </span>
                </Link>
              </div>
            </div>,
            document.body,
          )
        : null}
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </>
  );
}
