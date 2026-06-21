import { Zap } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Inline "thunder" loading icon — a filled lightning bolt that flickers and
 * pulses like it's charging. Inherits `currentColor`, so it sits naturally on
 * a button (white on the primary gradient) or anywhere text colour applies.
 */
export function ThunderLoader({ className }: { className?: string }) {
  return <Zap aria-hidden fill="currentColor" className={cn("thunder-loader h-4 w-4", className)} />;
}

/**
 * Full-area thunder loading state: a glowing, charging bolt with a pulsing
 * halo and a label. Used as a route/Suspense fallback.
 */
export function ThunderScreen({ label = "Loading…", className }: { label?: string; className?: string }) {
  return (
    <div className={cn("flex min-h-[50vh] flex-col items-center justify-center gap-4", className)}>
      <span className="relative flex h-16 w-16 items-center justify-center">
        <span className="absolute inset-0 animate-ping rounded-full bg-blue-400/20" />
        <span className="absolute inset-2 rounded-full bg-blue-500/10" />
        <Zap aria-hidden fill="currentColor" className="thunder-loader thunder-loader-glow relative h-8 w-8 text-primary" />
      </span>
      <p className="text-sm font-medium text-muted-foreground">{label}</p>
    </div>
  );
}
