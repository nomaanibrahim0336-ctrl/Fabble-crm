import { test, expect } from "@playwright/test";

/**
 * E2E test for the Ads module. Logs in separately as TEST_MANAGER_* since
 * Sync/Pause/Resume/Budget controls only render when canWrite (ads.write --
 * owner/manager). Real selectors from source (never modified):
 *   apps/web/src/app/(app)/ads/ads-table.tsx
 *     ("Sync now", "Pause"/"Resume", "Budget", "Update daily budget" dialog)
 */

test.describe("Ads (manager)", () => {
  test.skip(!process.env.TEST_MANAGER_EMAIL, "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD -- see tests/.env.example.");

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.TEST_MANAGER_EMAIL!);
    await page.getByLabel("Password").fill(process.env.TEST_MANAGER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
  });

  test("'Sync now' button calls POST /api/ads/sync", async ({ page }) => {
    await page.goto("/ads");
    const syncBtn = page.getByRole("button", { name: "Sync now" });
    test.skip(!(await syncBtn.isVisible().catch(() => false)), "ads.write is not granted to this account, or no campaigns exist.");

    const [request] = await Promise.all([
      page.waitForRequest((req) => req.url().endsWith("/api/ads/sync") && req.method() === "POST"),
      syncBtn.click(),
    ]);
    expect(request.method()).toBe("POST");
  });

  test("'Budget' row action opens the real 'Update daily budget' dialog", async ({ page }) => {
    await page.goto("/ads");
    const budgetBtn = page.getByRole("button", { name: "Budget" }).first();
    test.skip(!(await budgetBtn.isVisible().catch(() => false)), "No campaigns exist in this environment.");
    await budgetBtn.click();
    await expect(page.getByRole("dialog").getByText("Update daily budget")).toBeVisible();
    // Not submitting: a real budget change dispatches to the live Meta Ads
    // API for whatever campaign this environment has synced.
  });
});
