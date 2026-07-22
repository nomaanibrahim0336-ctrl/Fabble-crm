import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for the Ads module (ads.write). Real shapes read from
 * source (never modified):
 *   apps/web/src/app/api/ads/sync/route.ts
 *   apps/web/src/app/api/ads/campaigns/[id]/budget/route.ts
 *   apps/web/src/app/api/ads/campaigns/[id]/status/route.ts
 */

test.describe("Ads endpoints (unauthenticated)", () => {
  test("POST /api/ads/sync requires auth", async ({ request }) => {
    const res = await request.post("/api/ads/sync");
    expect(res.status()).toBe(401);
  });

  test("POST /api/ads/campaigns/:id/budget requires auth", async ({ request }) => {
    const res = await request.post("/api/ads/campaigns/00000000-0000-0000-0000-000000000000/budget", {
      data: { daily_budget: 1000 },
    });
    expect(res.status()).toBe(401);
  });
});

test.describe("Ads endpoints (view role -- denied ads.write)", () => {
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

  test("a view-only account is denied POST /api/ads/sync (ads.write)", async () => {
    const res = await authedRequest.post("/api/ads/sync");
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error?.code).toBe("FORBIDDEN");
  });
});

test.describe("Ads mutations (manager -- ads.write)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (needs ads.write) -- see tests/.env.example.",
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

  test("POST /api/ads/sync returns 409 NOT_CONNECTED when Meta Ads isn't connected (real, documented outcome)", async () => {
    const res = await managerRequest.post("/api/ads/sync");
    // Both are real, expected outcomes documented in the route -- 200 only
    // if this environment happens to have Meta Ads connected already.
    expect([200, 409]).toContain(res.status());
    if (res.status() === 409) {
      const body = await res.json();
      expect(body.error?.code).toBe("NOT_CONNECTED");
    }
  });

  test("POST .../budget rejects a non-positive daily_budget", async () => {
    const res = await managerRequest.post("/api/ads/campaigns/00000000-0000-0000-0000-000000000000/budget", {
      data: { daily_budget: -50 },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("POST .../budget on a non-existent campaign returns 404", async () => {
    const res = await managerRequest.post("/api/ads/campaigns/00000000-0000-0000-0000-000000000000/budget", {
      data: { daily_budget: 500 },
    });
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error?.code).toBe("NOT_FOUND");
  });

  test("POST .../status rejects a status outside the ACTIVE|PAUSED enum", async () => {
    const res = await managerRequest.post("/api/ads/campaigns/00000000-0000-0000-0000-000000000000/status", {
      data: { status: "ARCHIVED" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("POST .../status on a non-existent campaign returns 404", async () => {
    const res = await managerRequest.post("/api/ads/campaigns/00000000-0000-0000-0000-000000000000/status", {
      data: { status: "PAUSED" },
    });
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error?.code).toBe("NOT_FOUND");
  });
});
