/**
 * Shared theme-switching logic. Used by both the header ThemeToggle (quick
 * light/dark flip) and the Settings → Branding theme picker (full choice of
 * Light / Midnight / Charcoal / Sunset / Sunset Dark / Commerce / Commerce Dark).
 * Purely client-side — the choice lives in this browser's localStorage only,
 * never synced to the server, so each teammate picks their own independent of
 * what anyone else sees.
 *
 * Two independent axes make up a theme:
 *  - dark vs light — drives the `.dark` class (and every Tailwind `dark:`
 *    utility across the app).
 *  - accent family — drives the `data-theme-variant` attribute: unset for
 *    the default blue family (Light/Midnight), "charcoal" for the neutral
 *    graphite dark, "sunset" for the saffron/coral family, "commerce" for the
 *    Shopify/Polaris-inspired green family (flat surfaces, teal primary).
 */

export type ThemeName =
  | "light"
  | "dark"
  | "dark-charcoal"
  | "sunset"
  | "sunset-dark"
  | "commerce"
  | "commerce-dark";

const THEME_KEY = "theme";
/** Remembers which blue-family dark variant was last active, so the quick toggle restores "your" flavor of dark instead of always defaulting to Midnight. */
const LAST_DARK_KEY = "theme_last_dark";
const THEME_NAMES: readonly ThemeName[] = [
  "light",
  "dark",
  "dark-charcoal",
  "sunset",
  "sunset-dark",
  "commerce",
  "commerce-dark",
];

function isThemeName(value: string | null): value is ThemeName {
  return value !== null && (THEME_NAMES as readonly string[]).includes(value);
}

/** Reads the persisted theme, defaulting to "light" (matches the pre-hydration inline script in layout.tsx). */
export function getStoredTheme(): ThemeName {
  if (typeof window === "undefined") return "light";
  const stored = window.localStorage.getItem(THEME_KEY);
  return isThemeName(stored) ? stored : "light";
}

export function isDarkTheme(theme: ThemeName): boolean {
  return theme === "dark" || theme === "dark-charcoal" || theme === "sunset-dark" || theme === "commerce-dark";
}

/** The last blue-family dark variant the user had active, defaulting to Midnight. */
export function getLastDarkTheme(): "dark" | "dark-charcoal" {
  if (typeof window === "undefined") return "dark";
  return window.localStorage.getItem(LAST_DARK_KEY) === "dark-charcoal" ? "dark-charcoal" : "dark";
}

/**
 * The theme the quick header toggle should switch to from `theme`. Dark
 * variants return to the light rendition of the SAME accent family
 * (Sunset Dark → Sunset, Commerce Dark → Commerce, Midnight/Charcoal → Light);
 * light variants go to the last-used dark variant of their family.
 */
export function getToggleCounterpart(theme: ThemeName): ThemeName {
  switch (theme) {
    case "light":
      return getLastDarkTheme();
    case "dark":
    case "dark-charcoal":
      return "light";
    case "sunset":
      return "sunset-dark";
    case "sunset-dark":
      return "sunset";
    case "commerce":
      return "commerce-dark";
    case "commerce-dark":
      return "commerce";
  }
}

/** Applies a theme to the document and persists the choice. */
export function applyTheme(theme: ThemeName): void {
  const root = document.documentElement;
  root.classList.toggle("dark", isDarkTheme(theme));
  if (theme === "dark-charcoal") {
    root.setAttribute("data-theme-variant", "charcoal");
  } else if (theme === "sunset" || theme === "sunset-dark") {
    root.setAttribute("data-theme-variant", "sunset");
  } else if (theme === "commerce" || theme === "commerce-dark") {
    root.setAttribute("data-theme-variant", "commerce");
  } else {
    root.removeAttribute("data-theme-variant");
  }
  window.localStorage.setItem(THEME_KEY, theme);
  if (theme === "dark" || theme === "dark-charcoal") {
    window.localStorage.setItem(LAST_DARK_KEY, theme);
  }
}
