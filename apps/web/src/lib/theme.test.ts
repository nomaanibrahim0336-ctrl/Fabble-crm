import { describe, expect, it } from "vitest";

import { getToggleCounterpart, isDarkTheme } from "./theme";

describe("theme helpers", () => {
  it("marks commerce-dark as dark", () => {
    expect(isDarkTheme("commerce")).toBe(false);
    expect(isDarkTheme("commerce-dark")).toBe(true);
  });

  it("toggles commerce within its own family", () => {
    expect(getToggleCounterpart("commerce")).toBe("commerce-dark");
    expect(getToggleCounterpart("commerce-dark")).toBe("commerce");
  });

  it("keeps sunset and blue families separate from commerce", () => {
    expect(getToggleCounterpart("sunset")).toBe("sunset-dark");
    expect(getToggleCounterpart("sunset-dark")).toBe("sunset");
    expect(getToggleCounterpart("dark")).toBe("light");
    expect(getToggleCounterpart("dark-charcoal")).toBe("light");
  });
});
