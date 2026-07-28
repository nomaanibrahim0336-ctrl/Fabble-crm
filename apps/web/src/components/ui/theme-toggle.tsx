"use client";

import * as React from "react";
import { Moon, Sun } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  applyTheme,
  getStoredTheme,
  getToggleCounterpart,
  isDarkTheme,
  subscribeTheme,
  type ThemeName,
} from "@/lib/theme";

/**
 * Sun/moon switch: flips between light and dark, staying within the
 * current accent family (Sunset ↔ Sunset Dark, Commerce ↔ Commerce Dark,
 * blue restores whichever of Midnight/Charcoal was last active). For the
 * full choice of themes, see Settings → Branding.
 *
 * Always reads the live stored theme on click so a picker change cannot leave
 * this control stuck on a previous family (e.g. forever toggling Sunset).
 */
export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setTheme] = React.useState<ThemeName>("light");

  React.useEffect(() => {
    setTheme(getStoredTheme());
    return subscribeTheme(setTheme);
  }, []);

  const isDark = isDarkTheme(theme);

  function toggle() {
    const current = getStoredTheme();
    const next = getToggleCounterpart(current);
    applyTheme(next);
    setTheme(next);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      title={isDark ? "Switch to light mode" : "Switch to dark mode"}
      className={cn(
        "relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
        className,
      )}
    >
      <Sun className={cn("h-4 w-4 transition-all", isDark ? "scale-0 -rotate-90 opacity-0" : "scale-100 rotate-0 opacity-100")} />
      <Moon
        className={cn(
          "absolute h-4 w-4 transition-all",
          isDark ? "scale-100 rotate-0 opacity-100" : "scale-0 rotate-90 opacity-0",
        )}
      />
    </button>
  );
}
