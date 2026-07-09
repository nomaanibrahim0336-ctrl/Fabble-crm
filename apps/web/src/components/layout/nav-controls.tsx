"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, Home } from "lucide-react";

import { cn } from "@/lib/utils";

const ICON_BUTTON_CLASS =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground";

/**
 * Quick back/home navigation so you can always get back to a known place
 * regardless of which page you're on. Back uses browser history (same as
 * the browser's own back button); Home links straight to the dashboard and
 * hides itself when you're already there.
 */
export function NavControls({ className }: { className?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const isHome = pathname === "/";

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <button
        type="button"
        onClick={() => router.back()}
        aria-label="Go back"
        title="Go back"
        className={ICON_BUTTON_CLASS}
      >
        <ArrowLeft className="h-4 w-4" />
      </button>
      {!isHome ? (
        <Link href="/" aria-label="Go to dashboard" title="Go to dashboard" className={ICON_BUTTON_CLASS}>
          <Home className="h-4 w-4" />
        </Link>
      ) : null}
    </div>
  );
}
