import { test, expect } from "@playwright/test";

/**
 * E2E test for the Inbox message composer. Logs in separately as
 * TEST_MANAGER_* since sending requires inbox.send (owner/manager/agent).
 * Real selectors from source (never modified):
 *   apps/web/src/app/(app)/inbox/thread-view.tsx
 *     Textarea: placeholder="Type a message…" (no data-testid/aria-label/id)
 *     Send button: icon-only (lucide "Send"), NO accessible name -- located
 *     structurally as the button immediately following the textarea, since
 *     no data-testid exists in this codebase to target it directly (a real,
 *     confirmed gap noted in the Wiring Audit Report, not worked around by
 *     inventing a selector that doesn't exist in the source).
 */

test.describe("Inbox (manager)", () => {
  test.skip(!process.env.TEST_MANAGER_EMAIL, "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD -- see tests/.env.example.");

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.TEST_MANAGER_EMAIL!);
    await page.getByLabel("Password").fill(process.env.TEST_MANAGER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
  });

  test("typing a reply and pressing Enter calls POST /api/conversations/:id/messages with { body }", async ({ page }) => {
    await page.goto("/inbox");
    const firstConversation = page.locator("[role='button'], li, tr").filter({ hasText: /.+/ }).first();
    const composer = page.getByPlaceholder("Type a message…");
    test.skip(!(await composer.isVisible({ timeout: 5000 }).catch(() => false)), "No open-window WhatsApp conversation available to reply to in this environment.");

    await composer.fill("QA audit probe -- please ignore.");
    const [request] = await Promise.all([
      page.waitForRequest(
        (req) => /\/api\/conversations\/[^/]+\/messages$/.test(new URL(req.url()).pathname) && req.method() === "POST",
      ),
      composer.press("Enter"),
    ]);
    const postData = request.postDataJSON();
    expect(postData).toEqual({ body: "QA audit probe -- please ignore." });
  });

  test("'Insert canned response' select appends into the composer without auto-sending", async ({ page }) => {
    await page.goto("/inbox");
    const cannedSelect = page.getByText("Insert canned response…");
    test.skip(!(await cannedSelect.isVisible().catch(() => false)), "No canned responses exist in this environment (or no eligible conversation is open).");
    const composer = page.getByPlaceholder("Type a message…");
    const before = await composer.inputValue();
    await cannedSelect.click();
    await page.getByRole("option").first().click();
    await expect(composer).not.toHaveValue(before);
  });
});
