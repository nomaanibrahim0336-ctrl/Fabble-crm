import { test, expect } from "@playwright/test";

/**
 * E2E test for the new Canned Responses management page
 * (/settings/canned-responses). This is the fix for the confirmed
 * orphaned-endpoint finding in the Wiring Audit Report. Real selectors
 * from source (never modified after this pass):
 *   apps/web/src/app/(app)/settings/canned-responses/canned-responses-table.tsx
 *     data-testid="canned-response-new-button" / "canned-response-dialog" /
 *     "canned-response-title-input" / "canned-response-language-select" /
 *     "canned-response-body-input" / "canned-response-save-button" /
 *     "canned-response-delete-{id}"
 *
 * Unlike the courier/order dialogs (which stop at "dialog opens"), this
 * spec completes a full create -> verify -> delete cycle for real, since
 * the fixture is data the test itself creates and is safe to destroy.
 */

test.describe("Canned responses (manager)", () => {
  test.skip(!process.env.TEST_MANAGER_EMAIL, "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD -- see tests/.env.example.");

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.TEST_MANAGER_EMAIL!);
    await page.getByLabel("Password").fill(process.env.TEST_MANAGER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
  });

  test("create a canned response through the real dialog, see it in the table, then delete it for real", async ({ page }) => {
    await page.goto("/settings/canned-responses");
    const newBtn = page.getByTestId("canned-response-new-button");
    test.skip(!(await newBtn.isVisible().catch(() => false)), "inbox.send is not granted to this account.");

    const title = `QA E2E probe ${Date.now()}`;

    const [createRequest] = await Promise.all([
      page.waitForRequest((req) => req.url().endsWith("/api/canned-responses") && req.method() === "POST"),
      (async () => {
        await newBtn.click();
        await expect(page.getByTestId("canned-response-dialog")).toBeVisible();
        await page.getByTestId("canned-response-title-input").fill(title);
        await page.getByTestId("canned-response-body-input").fill("Automated E2E test canned response -- safe to delete.");
        await page.getByTestId("canned-response-save-button").click();
      })(),
    ]);
    expect(createRequest.postDataJSON().title).toBe(title);

    // Real completion: the row must actually appear after router.refresh().
    const row = page.getByRole("row", { name: new RegExp(title) });
    await expect(row).toBeVisible();

    // Real deletion, not just a dialog-open check -- this fixture is safe
    // to destroy since the test created it itself.
    page.once("dialog", (dialog) => dialog.accept());
    const [deleteRequest] = await Promise.all([
      page.waitForRequest((req) => /\/api\/canned-responses\/[^/]+$/.test(new URL(req.url()).pathname) && req.method() === "DELETE"),
      row.getByRole("button", { name: "Delete" }).click(),
    ]);
    expect(deleteRequest.method()).toBe("DELETE");
    await expect(row).not.toBeVisible();
  });

  test("read-only account sees the table but no 'New canned response' button", async ({ page }) => {
    // Re-authenticate as the shared viewer session for this one assertion.
    await page.context().clearCookies();
    await page.goto("/login");
    const email = process.env.TEST_USER_EMAIL;
    test.skip(!email, "Requires TEST_USER_EMAIL/TEST_USER_PASSWORD -- see tests/.env.example.");
    await page.getByLabel("Email").fill(email!);
    await page.getByLabel("Password").fill(process.env.TEST_USER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });

    await page.goto("/settings/canned-responses");
    const isViewer = !(await page.getByTestId("canned-response-new-button").isVisible().catch(() => false));
    test.skip(!isViewer, "This account has inbox.send -- not a useful read-only assertion.");
    await expect(page.getByText("Read-only")).toBeVisible();
    await expect(page.getByTestId("canned-responses-table")).toBeVisible();
  });
});
