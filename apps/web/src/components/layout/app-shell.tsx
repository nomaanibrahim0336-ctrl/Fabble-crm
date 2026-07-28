"use client";

import { useState } from "react";
import type { Role } from "@fabble/shared";

import { Sidebar } from "@/components/layout/sidebar";
import { TopBar } from "@/components/layout/top-bar";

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
    <div className="flex h-screen flex-col overflow-hidden bg-background">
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

      <TopBar
        appName={appName}
        logoUrl={logoUrl}
        userName={userName}
        role={role}
        onOpenNavigation={() => setOpen(true)}
      />

      {open ? (
        <div className="fixed inset-0 z-[70] lg:hidden">
          <div
            className="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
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

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          userName={userName}
          role={role}
          appName={appName}
          logoUrl={logoUrl}
          className="hidden lg:flex"
          collapsible
          desktopUnderTopBar
        />
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain bg-background">
          <div className="mx-auto w-full max-w-[1600px] p-4 sm:p-5 lg:p-6 xl:p-7">{children}</div>
        </main>
      </div>
    </div>
  );
}
