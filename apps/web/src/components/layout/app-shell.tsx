"use client";

import { useState } from "react";
import { Menu } from "lucide-react";
import type { Role } from "@fabble/shared";

import { NavControls } from "@/components/layout/nav-controls";
import { Sidebar } from "@/components/layout/sidebar";

interface AppShellProps {
  userName: string;
  role: Role;
  appName: string;
  logoUrl: string | null;
  backgroundImageUrl: string | null;
  backgroundOpacity: number;
  children: React.ReactNode;
}

/**
 * Mobile-responsive app shell (spec 11, Phase 4 mobile pass). On `lg+`
 * screens the sidebar is always visible. Below that, it collapses behind a
 * hamburger button in a top bar and slides in as an overlay drawer.
 */
export function AppShell({
  userName,
  role,
  appName,
  logoUrl,
  backgroundImageUrl,
  backgroundOpacity,
  children,
}: AppShellProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      {backgroundImageUrl ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 -z-10"
          style={{
            backgroundImage: `url(${backgroundImageUrl})`,
            backgroundSize: "cover",
            backgroundPosition: "center",
            backgroundRepeat: "no-repeat",
            opacity: backgroundOpacity / 100,
          }}
        />
      ) : null}
      <div className="flex h-14 items-center justify-between border-b bg-card px-4 lg:hidden">
        <div className="flex min-w-0 items-center gap-2 overflow-hidden">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt={appName} className="h-8 w-8 shrink-0 object-contain" />
          ) : null}
          <span className="truncate text-base font-semibold tracking-tight">{appName}</span>
        </div>
        <div className="flex items-center gap-1">
          <NavControls />
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open navigation menu"
            className="rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>
      </div>

      {open ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-black/50"
            aria-hidden="true"
            onClick={() => setOpen(false)}
          />
          <Sidebar
            userName={userName}
            role={role}
            appName={appName}
            logoUrl={logoUrl}
            className="absolute inset-y-0 left-0 z-50"
            onNavigate={() => setOpen(false)}
          />
        </div>
      ) : null}

      <Sidebar
        userName={userName}
        role={role}
        appName={appName}
        logoUrl={logoUrl}
        className="hidden lg:flex"
        collapsible
      />

      <main className="flex-1 overflow-y-auto bg-background p-4 lg:p-6">{children}</main>
    </div>
  );
}
