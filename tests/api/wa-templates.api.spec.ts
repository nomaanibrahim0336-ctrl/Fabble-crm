import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for WhatsApp templates. Real shapes read from source
 * (never modified):
 *   apps/web/src/app/api/wa-templates/route.ts        (GET -- view)
 *   apps/web/src/app/api/wa-templates/sync/route.ts   (POST -- automations.edit)
 */

test.describe("WA templates endpoints (unauthenticated)", () => {
  test("GET /api/wa-templates requires auth", async ({ request }) => {
    const res = await request.get("/api/wa-templates");
    expect(res.status()).toBe(401);
  });

  test("POST /api/wa-templates/sync requires auth", async ({ request }) => {
    const res = await request.post("/api/wa-templates/sync");
    expect(res.status()).toBe(401);
  });
});

test.describe("GET /api/wa-templates (view role)", () => {
  test.skip(!process.env.TEST_USER_EMAIL, "Requires TEST_USER_EMAIL/TEST_USER_PASSWORD -- see tests/.env.example.");

  let authedRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    authedRequest = await loginAs(browser, baseURL, process.env.TEST_USER_EMAIL!, process.env.TEST_USER_PASSWORD!);
    await browser.close();
  });

  test.afterAll(async () => {
    await authedRequest?.dispose();
  });

  test("returns a templates list shape", async () => {
    const res = await authedRequest.get("/api/wa-templates");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.templates)).toBeTruthy();
  });

  test("?status=APPROVED filters without erroring", async () => {
    const res = await authedRequest.get("/api/wa-templates?status=APPROVED");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.templates)).toBeTruthy();
    for (const t of body.templates) expect(t.status).toBe("APPROVED");
  });

  test("a view-only account is denied POST /api/wa-templates/sync (automations.edit)", async () => {
    const res = await authedRequest.post("/api/wa-templates/sync");
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error?.code).toBe("FORBIDDEN");
  });
});

test.describe("POST /api/wa-templates/sync (manager -- automations.edit)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (needs automations.edit) -- see tests/.env.example.",
  );

  let managerRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    managerRequest = await loginAs(browser, baseURL, process.env.TEST_MANAGER_EMAIL!, process.env.TEST_MANAGER_PASSWORD!);
    await browser.close();
  });

  test.afterAll(async () => {
    await managerRequest?.dispose();
  });

  test("returns 400 NOT_CONNECTED when WhatsApp isn't connected, or a real synced count when it is", async () => {
    const res = await managerRequest.post("/api/wa-templates/sync");
    expect([200, 400]).toContain(res.status());
    const body = await res.json();
    if (res.status() === 400) {
      expect(body.error?.code).toBe("NOT_CONNECTED");
    } else {
      expect(body.ok).toBe(true);
      expect(typeof body.synced).toBe("number");
    }
  });
});
