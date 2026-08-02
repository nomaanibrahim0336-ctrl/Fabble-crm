import { test as setup, expect } from "@playwright/test";
import path from "node:path";

// Logs in through the REAL /login page (apps/web/src/app/(auth)/login/page.tsx
// -- read, not modified -- has labeled email/password inputs and a submit
// Button) and saves the resulting session so e2e specs start already
// authenticated. Runs once as the "e2e-setup" project (see playwright.config.ts).

// Prefer the MANAGER account for this shared session, falling back to
// TEST_USER_*. The specs that reuse it assert on capability-gated UI:
// orders/page.tsx renders "New order" only with `orders.write` and "Export"
// only with `data.export`; customers/page.tsx gates "Export" the same way;
// inventory needs `inventory.adjust`; the inbox composer needs `inbox.send`.
// TEST_USER_* is documented as view-only, so on the first real run those
// elements were simply absent and the specs failed as a 30s click timeout /
// "not visible" -- the UI hiding was correct, the session was just too
// low-privileged to see what the specs were written against.
//
// A manager (not an owner) is deliberate: it keeps the RBAC specs meaningful,
// since rbac.e2e.spec.ts gates on `team.manage`, which stays owner-only, and
// automations.e2e.spec.ts's read-only assertion self-skips when the session
// can edit -- so both degrade cleanly instead of failing.
const email = process.env.TEST_MANAGER_EMAIL ?? process.env.TEST_USER_EMAIL;
const password = process.env.TEST_MANAGER_PASSWORD ?? process.env.TEST_USER_PASSWORD;

setup("authenticate", async ({ page }) => {
  if (!email || !password) {
    throw new Error(
      "No credentials for the shared e2e session. Set TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (preferred) or TEST_USER_EMAIL/TEST_USER_PASSWORD -- copy tests/.env.example to tests/.env and fill in a real signed-up user for the environment under test.",
    );
  }

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /log in|sign in/i }).click();

  // The protected layout (src/middleware.ts) redirects an authenticated
  // session off /login -- landing anywhere else confirms the session took.
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });

  await page.context().storageState({ path: path.resolve(__dirname, "..", ".auth", "user.json") });
});
