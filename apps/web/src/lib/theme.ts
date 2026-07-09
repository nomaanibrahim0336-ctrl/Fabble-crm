/**
 * Shared theme-switching logic. Used by both the header ThemeToggle (quick
 * light/dark flip) and the Settings → Branding theme picker (full choice of
 * light / dark / charcoal). Purely client-side — the choice lives in this
 * browser's localStorage only, never synced to the server, so each teammate
 * picks their own independent of what anyone else sees.
 */

export type ThemeName = "light" | "dark" | "dark-charcoal";

const THEME_KEY = "theme";
/** Remembers which dark variant was last active, so the quick toggle restores "your" flavor of dark instead of always defaulting to the navy theme. */
const LAST_DARK_KEY = "theme_last_dark";
const THEME_NAMES: readonly ThemeName[] = ["light", "dark", "dark-charcoal"];

function isThemeName(value: string | null): value is ThemeName {
  return value !== null && (THEME_NAMES as readonly string[]).includes(value);
}

/** Reads the persisted theme, defaulting to "light" (matches the pre-hydration inline script in layout.tsx). */
export function getStoredTheme(): ThemeName {
  if (typeof window === "undefined") return "light";
  const stored = window.localStorage.getItem(THEME_KEY);
  return isThemeName(stored) ? stored : "light";
}

/** The last dark variant the user had active, defaulting to the original navy theme. */
export function getLastDarkTheme(): Exclude<ThemeName, "light"> {
  if (typeof window === "undefined") return "dark";
  return window.localStorage.getItem(LAST_DARK_KEY) === "dark-charcoal" ? "dark-charcoal" : "dark";
}

/** Applies a theme to the document and persists the choice. */
export function applyTheme(theme: ThemeName): void {
  const root = document.documentElement;
  root.classList.toggle("dark", theme !== "light");
  if (theme === "dark-charcoal") {
    root.setAttribute("data-theme-variant", "charcoal");
  } else {
    root.removeAttribute("data-theme-variant");
  }
  window.localStorage.setItem(THEME_KEY, theme);
  if (theme !== "light") {
    window.localStorage.setItem(LAST_DARK_KEY, theme);
  }
}
