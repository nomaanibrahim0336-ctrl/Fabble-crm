import { test, expect } from "@playwright/test";

/**
 * E2E test for Settings > Branding. Logs in separately as an owner-level
 * account (TEST_OWNER_* if set, else falls back to TEST_MANAGER_* -- that
 * account may or may not actually be an owner; the test documents whatever
 * is really visible rather than assuming). Real selectors from source
 * (never modified):
 *   apps/web/src/app/(app)/settings/branding/branding-form.tsx
 *     ("Upload logo"/"Replace logo", "Upload image"/"Replace image", "Save changes")
 */

test.describe("Branding page", () => {
  const email = process.env.TEST_OWNER_EMAIL ?? process.env.TEST_MANAGER_EMAIL;
  const password = process.env.TEST_OWNER_PASSWORD ?? process.env.TEST_MANAGER_PASSWORD;

  test.skip(!email, "Requires TEST_OWNER_EMAIL/PASSWORD or TEST_MANAGER_EMAIL/PASSWORD -- see tests/.env.example.");

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(email!);
    await page.getByLabel("Password").fill(password!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
  });

  test("Name & tagline form's 'Save changes' button calls PATCH /api/settings/branding", async ({ page }) => {
    await page.goto("/settings/branding");
    const nameInput = page.locator("#app_name");
    test.skip(!(await nameInput.isVisible().catch(() => false)), "integrations.manage is not granted to this account.");

    const currentValue = await nameInput.inputValue();
    await nameInput.fill(currentValue); // no-op change, just to exercise the real submit path safely

    const [request] = await Promise.all([
      page.waitForRequest((req) => req.url().endsWith("/api/settings/branding") && req.method() === "PATCH"),
      page.getByRole("button", { name: "Save changes" }).click(),
    ]);
    const postData = request.postDataJSON();
    expect(typeof postData.app_name).toBe("string");
  });

  test("'Upload logo' button is wired to a real file input, not a dead button", async ({ page }) => {
    await page.goto("/settings/branding");
    const uploadBtn = page.getByRole("button", { name: /^(Upload logo|Replace logo)$/ });
    test.skip(!(await uploadBtn.isVisible().catch(() => false)), "integrations.manage is not granted to this account.");
    // The button click()s a hidden <input type=file> ref rather than being
    // its own file chooser trigger (fileRef.current?.click()) -- confirm a
    // real file chooser opens rather than assuming the click does nothing.
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), uploadBtn.click()]);
    expect(chooser).toBeTruthy();
  });
});
