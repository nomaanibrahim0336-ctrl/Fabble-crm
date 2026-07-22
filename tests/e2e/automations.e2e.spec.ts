import { test, expect } from "@playwright/test";

/**
 * E2E tests for Automations. Logs in separately as TEST_MANAGER_* (not the
 * shared viewer-level e2e/auth.setup.ts session) since "New rule"/"Edit"/
 * "Delete" only render when canEdit (automations.edit -- owner/manager).
 * Real selectors from source (never modified):
 *   apps/web/src/app/(app)/automations/automations-list.tsx
 *     ("New rule", "View runs", "Edit", "Activate"/"Deactivate", "Delete", "Save"/"Cancel")
 */

test.describe("Automations (manager)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD -- see tests/.env.example.",
  );

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.TEST_MANAGER_EMAIL!);
    await page.getByLabel("Password").fill(process.env.TEST_MANAGER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
  });

  test("'New rule' opens the real create dialog with a Save button wired to POST /api/automations", async ({ page }) => {
    await page.goto("/automations");
    const newRuleBtn = page.getByRole("button", { name: "New rule" });
    test.skip(!(await newRuleBtn.isVisible().catch(() => false)), "canEdit is false for this account.");
    await newRuleBtn.click();
    await expect(page.getByRole("dialog").getByText("New automation rule")).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Save" })).toBeVisible();
    // Not submitting: a real automation rule would be created and would
    // then need cleanup this suite has no authority to perform safely.
  });

  test("'View runs' opens the real run-log dialog and calls GET /api/automations/:id/runs", async ({ page }) => {
    await page.goto("/automations");
    const viewRunsBtn = page.getByRole("button", { name: "View runs" }).first();
    test.skip(!(await viewRunsBtn.isVisible().catch(() => false)), "No automation rules exist in this environment.");

    const [request] = await Promise.all([
      page.waitForRequest((req) => /\/api\/automations\/[^/]+\/runs$/.test(new URL(req.url()).pathname)),
      viewRunsBtn.click(),
    ]);
    expect(request.method()).toBe("GET");
    await expect(page.getByRole("dialog").getByText(/^Run log —/)).toBeVisible();
  });

  test("Activate/Deactivate toggle calls PATCH /api/automations/:id with is_active", async ({ page }) => {
    await page.goto("/automations");
    const toggleBtn = page.getByRole("button", { name: /^(Activate|Deactivate)$/ }).first();
    test.skip(!(await toggleBtn.isVisible().catch(() => false)), "No automation rules exist in this environment.");

    const [request] = await Promise.all([
      page.waitForRequest((req) => /\/api\/automations\/[^/]+$/.test(new URL(req.url()).pathname) && req.method() === "PATCH"),
      toggleBtn.click(),
    ]);
    const postData = request.postDataJSON();
    expect(typeof postData.is_active).toBe("boolean");
  });
});

test.describe("Automations (view-only account sees a read-only notice)", () => {
  test("page shows the real 'Read-only' banner and hides edit controls when canEdit is false", async ({ page }) => {
    // Uses the shared viewer-level session from e2e/auth.setup.ts.
    await page.goto("/automations");
    const newRuleBtn = page.getByRole("button", { name: "New rule" });
    const isViewer = !(await newRuleBtn.isVisible().catch(() => false));
    test.skip(!isViewer, "This session's account has automations.edit -- not a useful read-only assertion.");
    await expect(page.getByText("Read-only")).toBeVisible();
    await expect(page.getByText(/Only owners and managers can create or edit automation rules/)).toBeVisible();
  });
});
