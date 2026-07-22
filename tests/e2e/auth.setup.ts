import { test as setup, expect } from "@playwright/test";
import path from "node:path";

// Logs in through the REAL /login page (apps/web/src/app/(auth)/login/page.tsx
// -- read, not modified -- has labeled email/password inputs and a submit
// Button) and saves the resulting session so e2e specs start already
// authenticated. Runs once as the "e2e-setup" project (see playwright.config.ts).

const email = process.env.TEST_USER_EMAIL;
const password = process.env.TEST_USER_PASSWORD;

setup("authenticate", async ({ page }) => {
  if (!email || !password) {
    throw new Error(
      "TEST_USER_EMAIL / TEST_USER_PASSWORD are not set. Copy tests/.env.example to tests/.env and fill in a real signed-up user for the environment under test.",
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
