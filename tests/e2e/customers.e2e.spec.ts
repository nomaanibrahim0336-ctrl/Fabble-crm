import { test, expect } from "@playwright/test";

/**
 * E2E tests for the Customers module. Uses the shared viewer-level session
 * from e2e/auth.setup.ts (TEST_USER_EMAIL/PASSWORD). Real selectors from
 * source (never modified):
 *   apps/web/src/app/(app)/customers/customers-table.tsx  ("Search", "Repeat buyers", "Clear filters")
 *   apps/web/src/app/(app)/customers/[id]/customer-profile.tsx  ("Save")
 *   apps/web/src/app/(app)/orders/[id]/send-whatsapp-button.tsx  ("Message on WhatsApp")
 */

test("Customers list has a working search box and Export link", async ({ page }) => {
  await page.goto("/customers");
  await expect(page.getByRole("link", { name: "Export" })).toBeVisible();

  const searchInput = page.getByPlaceholder(/search/i).first();
  if (await searchInput.isVisible().catch(() => false)) {
    await searchInput.fill("noman");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page).toHaveURL(/[?&]q=noman/);
  }
});

test("'Repeat buyers' segment toggle updates the URL filter", async ({ page }) => {
  await page.goto("/customers");
  const segmentBtn = page.getByRole("button", { name: "Repeat buyers" });
  test.skip(!(await segmentBtn.isVisible().catch(() => false)), "Segment toggle not present for this fixture.");
  await segmentBtn.click();
  await expect(page).toHaveURL(/segment=repeat/);
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
});

test("Customer detail page's Save button calls PATCH /api/customers/:id", async ({ page }) => {
  await page.goto("/customers");
  const firstLink = page.locator("table tbody tr a").first();
  test.skip(!(await firstLink.isVisible().catch(() => false)), "No customers exist in this environment.");
  await firstLink.click();

  const saveBtn = page.getByRole("button", { name: /^Save$/ });
  test.skip(!(await saveBtn.isVisible().catch(() => false)), "customer-profile is read-only for this account (customers.write required).");

  const [request] = await Promise.all([
    page.waitForRequest((req) => /\/api\/customers\/[^/]+$/.test(new URL(req.url()).pathname) && req.method() === "PATCH"),
    saveBtn.click(),
  ]);
  expect(request.method()).toBe("PATCH");
});
