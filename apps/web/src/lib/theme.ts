/**
 * Shared theme-switching logic. Used by both the header ThemeToggle (quick
 * light/dark flip) and the Settings → Branding theme picker (full choice of
 * Light / Midnight / Charcoal / Sunset / Sunset Dark / Commerce / Commerce Dark /
 * Obsidian Dark).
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
 *    "obsidian" for ultra-dark minimalist (charcoal workspace, pitch-black chrome,
 *    line-based structure, no shadows).
 */

export type ThemeName =
  | "light"
  | "dark"
  | "dark-charcoal"
  | "sunset"
  | "sunset-dark"
  | "commerce"
  | "commerce-dark"
  | "obsidian-dark";

const THEME_KEY = "theme";
/** Remembers which blue-family dark variant was last active, so the quick toggle restores "your" flavor of dark instead of always defaulting to Midnight. */
const LAST_DARK_KEY = "theme_last_dark";
/** Dispatched on `window` after every successful applyTheme so React UI stays in sync. */
export const THEME_CHANGE_EVENT = "fabble-theme-change";

const THEME_NAMES: readonly ThemeName[] = [
  "light",
  "dark",
  "dark-charcoal",
  "sunset",
  "sunset-dark",
  "commerce",
  "commerce-dark",
  "obsidian-dark",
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
  return (
    theme === "dark" ||
    theme === "dark-charcoal" ||
    theme === "sunset-dark" ||
    theme === "commerce-dark" ||
    theme === "obsidian-dark"
  );
}

/** Accent family for a theme — used to keep night/day toggles inside the same family. */
export function getThemeFamily(theme: ThemeName): "blue" | "charcoal" | "sunset" | "commerce" | "obsidian" {
  switch (theme) {
    case "dark-charcoal":
      return "charcoal";
    case "sunset":
    case "sunset-dark":
      return "sunset";
    case "commerce":
    case "commerce-dark":
      return "commerce";
    case "obsidian-dark":
      return "obsidian";
    default:
      return "blue";
  }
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
    case "obsidian-dark":
      return "light";
  }
}

/** DOM + localStorage attributes that represent `theme`. Exported for tests. */
export function resolveThemeDomState(theme: ThemeName): {
  dark: boolean;
  variant: "charcoal" | "sunset" | "commerce" | "obsidian" | null;
} {
  if (theme === "dark-charcoal") return { dark: true, variant: "charcoal" };
  if (theme === "sunset" || theme === "sunset-dark") {
    return { dark: isDarkTheme(theme), variant: "sunset" };
  }
  if (theme === "commerce" || theme === "commerce-dark") {
    return { dark: isDarkTheme(theme), variant: "commerce" };
  }
  if (theme === "obsidian-dark") return { dark: true, variant: "obsidian" };
  return { dark: isDarkTheme(theme), variant: null };
}

/** Applies a theme to the document and persists the choice. */
export function applyTheme(theme: ThemeName): void {
  const root = document.documentElement;
  const { dark, variant } = resolveThemeDomState(theme);

  root.classList.toggle("dark", dark);
  if (variant) {
    root.setAttribute("data-theme-variant", variant);
  } else {
    root.removeAttribute("data-theme-variant");
  }

  window.localStorage.setItem(THEME_KEY, theme);
  if (theme === "dark" || theme === "dark-charcoal") {
    window.localStorage.setItem(LAST_DARK_KEY, theme);
  }

  window.dispatchEvent(new CustomEvent<ThemeName>(THEME_CHANGE_EVENT, { detail: theme }));
}

/**
 * Subscribe to theme changes from applyTheme (same tab) and storage events
 * (other tabs). Returns an unsubscribe function.
 */
export function subscribeTheme(listener: (theme: ThemeName) => void): () => void {
  if (typeof window === "undefined") return () => undefined;

  const onChange = (event: Event) => {
    const detail = (event as CustomEvent<ThemeName>).detail;
    listener(isThemeName(detail) ? detail : getStoredTheme());
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_KEY || event.key === null) {
      listener(getStoredTheme());
    }
  };

  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}
