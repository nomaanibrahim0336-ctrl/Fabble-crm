import { request as pwRequest, type APIRequestContext, type Browser } from "@playwright/test";

/**
 * Shared login helper for API contract specs. Logs in through the real
 * /login page (apps/web/src/app/(auth)/login/page.tsx -- read, never
 * modified) once per call and returns a plain HTTP APIRequestContext that
 * reuses the resulting session cookies, so pure-HTTP specs don't need a
 * browser for every request.
 */
export async function loginAs(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  password: string,
): Promise<APIRequestContext> {
  const page = await browser.newPage({ baseURL });
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /log in|sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
  const storageState = await page.context().storageState();
  await page.close();
  return pwRequest.newContext({ baseURL, storageState });
}
