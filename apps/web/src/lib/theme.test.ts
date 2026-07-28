import { describe, expect, it } from "vitest";

import {
  getThemeFamily,
  getToggleCounterpart,
  isDarkTheme,
  resolveThemeDomState,
} from "./theme";

describe("theme helpers", () => {
  it("marks commerce-dark as dark", () => {
    expect(isDarkTheme("commerce")).toBe(false);
    expect(isDarkTheme("commerce-dark")).toBe(true);
  });

  it("toggles commerce within its own family", () => {
    expect(getToggleCounterpart("commerce")).toBe("commerce-dark");
    expect(getToggleCounterpart("commerce-dark")).toBe("commerce");
    expect(getThemeFamily("commerce")).toBe("commerce");
    expect(getThemeFamily("commerce-dark")).toBe("commerce");
  });

  it("keeps sunset and blue families separate from commerce", () => {
    expect(getToggleCounterpart("sunset")).toBe("sunset-dark");
    expect(getToggleCounterpart("sunset-dark")).toBe("sunset");
    expect(getToggleCounterpart("dark")).toBe("light");
    expect(getToggleCounterpart("dark-charcoal")).toBe("light");
  });

  it("never jumps a non-sunset theme into the sunset family on night toggle", () => {
    const nightTargets = {
      light: getToggleCounterpart("light"),
      commerce: getToggleCounterpart("commerce"),
      dark: getToggleCounterpart("dark"),
      "dark-charcoal": getToggleCounterpart("dark-charcoal"),
      "commerce-dark": getToggleCounterpart("commerce-dark"),
    } as const;

    expect(getThemeFamily(nightTargets.commerce)).toBe("commerce");
    expect(getThemeFamily(nightTargets["commerce-dark"])).toBe("commerce");
    expect(getThemeFamily(nightTargets.dark)).toBe("blue");
    expect(getThemeFamily(nightTargets["dark-charcoal"])).toBe("blue");
    // light → last blue dark (midnight or charcoal), never sunset
    expect(["dark", "dark-charcoal"]).toContain(nightTargets.light);
    expect(getThemeFamily(nightTargets.light)).not.toBe("sunset");
  });

  it("marks obsidian-dark as dark and toggles to light", () => {
    expect(isDarkTheme("obsidian-dark")).toBe(true);
    expect(getToggleCounterpart("obsidian-dark")).toBe("light");
    expect(getThemeFamily("obsidian-dark")).toBe("obsidian");
  });

  it("maps each theme to the correct DOM dark/variant pair", () => {
    expect(resolveThemeDomState("light")).toEqual({ dark: false, variant: null });
    expect(resolveThemeDomState("dark")).toEqual({ dark: true, variant: null });
    expect(resolveThemeDomState("dark-charcoal")).toEqual({ dark: true, variant: "charcoal" });
    expect(resolveThemeDomState("sunset")).toEqual({ dark: false, variant: "sunset" });
    expect(resolveThemeDomState("sunset-dark")).toEqual({ dark: true, variant: "sunset" });
    expect(resolveThemeDomState("commerce")).toEqual({ dark: false, variant: "commerce" });
    expect(resolveThemeDomState("commerce-dark")).toEqual({ dark: true, variant: "commerce" });
    expect(resolveThemeDomState("obsidian-dark")).toEqual({ dark: true, variant: "obsidian" });
  });
});
