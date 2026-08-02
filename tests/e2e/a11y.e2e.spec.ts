import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Automated accessibility scan (axe-core) of the app's main authenticated
 * pages, using the shared viewer-level session from e2e/auth.setup.ts.
 * Scoped to "critical" and "serious" impact violations only -- axe's
 * "moderate"/"minor" categories include a lot of subjective/contextual
 * rules that would make this suite noisy without a design-system review,
 * which is out of scope for a QA audit. Violations are reported with their
 * real target selectors (from axe, not guessed) so they're directly
 * actionable.
 */

const PAGES = [
  "/orders",
  "/customers",
  "/inventory",
  "/inbox",
  "/automations",
  "/ads",
  "/settings",
  "/settings/branding",
  "/settings/canned-responses",
  "/settings/templates",
];

for (const path of PAGES) {
  test(`${path} has no critical/serious accessibility violations`, async ({ page }) => {
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    test.skip(!response?.ok(), `${path} did not load successfully in this environment.`);

    // `goto()` resolves on the document response, but this is a Next.js App
    // Router app: it hydrates and can client-navigate (and middleware.ts may
    // redirect) *after* that point. axe injects and evaluates script in the
    // page, so scanning while a navigation is still in flight tears the
    // execution context out from under it -- every one of these specs failed
    // with "page.evaluate: Execution context was destroyed, most likely
    // because of a navigation" on the first real run, reporting nothing about
    // accessibility either way.
    //
    // Waiting for `load` plus the app shell's real <main>
    // (components/layout/app-shell.tsx) pins the scan to a settled page.
    // Deliberately NOT waitForLoadState("networkidle"): /inbox holds an open
    // Supabase Realtime socket, so the network never goes idle there.
    await page.waitForLoadState("load");
    await page.locator("main").first().waitFor({ state: "visible", timeout: 15_000 });

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();

    const severe = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");

    if (severe.length > 0) {
      const summary = severe
        .map((v) => `- [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} element(s), e.g. ${v.nodes[0]?.target.join(" ")})`)
        .join("\n");
      expect(severe, `Accessibility violations on ${path}:\n${summary}`).toEqual([]);
    }
  });
}
