"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";

import { RedisSaverToggle } from "@/components/redis-saver-control";

/**
 * Dashboard control for the Redis Saver (sleep/wake) feature — always visible
 * to owners so they can enable or disable it without opening Settings.
 */
export function DashboardWorkerBanner() {
  return (
    <div className="dash-item space-y-2" style={{ animationDelay: "80ms" }}>
      <RedisSaverToggle compact />
      <div className="flex justify-end">
        <Button asChild size="sm" variant="ghost" className="h-8 text-xs text-muted-foreground">
          <Link href="/settings/system-health">Worker settings</Link>
        </Button>
      </div>
    </div>
  );
}
