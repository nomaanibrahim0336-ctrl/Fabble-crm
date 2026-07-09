"use client";

import * as React from "react";
import { Moon, Sun } from "lucide-react";

import { cn } from "@/lib/utils";
import { applyTheme, getLastDarkTheme, getStoredTheme } from "@/lib/theme";

/**
 * Sun/moon switch: flips between light and the user's preferred dark theme
 * (whichever dark variant — navy or charcoal — they last had active). For
 * the full choice of themes, see Settings → Branding.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const [isDark, setIsDark] = React.useState(false);

  React.useEffect(() => {
    setIsDark(getStoredTheme() !== "light");
  }, []);

  function toggle() {
    const next = isDark ? "light" : getLastDarkTheme();
    setIsDark(next !== "light");
    applyTheme(next);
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
