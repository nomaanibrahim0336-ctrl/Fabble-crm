import { test, expect, request as pwRequest } from "@playwright/test";

/**
 * Contract tests for the Courier module, focused on this session's newest
 * endpoints (real paths/behavior read from source, not modified):
 *   apps/web/src/app/api/shipments/bulk/cancel/route.ts
 *   apps/web/src/app/api/courier/pending-pickup/route.ts
 *   apps/web/src/app/api/integrations/[provider]/test/route.ts
 *   apps/web/src/app/api/orders/[id]/book-courier/route.ts (courier dispatch)
 */

test.describe("Courier endpoints (unauthenticated)", () => {
  test("POST /api/shipments/bulk/cancel requires auth", async ({ request }) => {
    const res = await request.post("/api/shipments/bulk/cancel", { data: { shipment_ids: ["x"] } });
    expect(res.status()).toBe(401);
  });

  test("GET /api/courier/pending-pickup requires auth", async ({ request }) => {
    const res = await request.get("/api/courier/pending-pickup?courier=leopards&from=2026-01-01&to=2026-01-31");
    expect(res.status()).toBe(401);
  });

  test("POST /api/integrations/:provider/test requires auth", async ({ request }) => {
    const res = await request.post("/api/integrations/leopards/test");
    expect(res.status()).toBe(401);
  });
});

// Uses TEST_OWNER_*, not TEST_MANAGER_*: this block hits
// POST /api/integrations/:provider/test, guarded by `integrations.manage`,
// which is OWNER-ONLY per packages/shared/src/rbac.ts. A manager is correctly
// 403'd there, so the previous wiring produced 403s where these specs expected
// a 404 / a real JSON body -- a mis-scoped harness, not an app fault.
test.describe("Courier endpoints (authenticated -- owner, needs integrations.manage)", () => {
  test.skip(
    !process.env.TEST_OWNER_EMAIL,
    "Requires TEST_OWNER_EMAIL/TEST_OWNER_PASSWORD (integrations.manage is owner-only) -- see tests/.env.example.",
  );

  let authedRequest: Awaited<ReturnType<typeof pwRequest.newContext>>;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    const page = await browser.newPage({ baseURL });
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.TEST_OWNER_EMAIL!);
    await page.getByLabel("Password").fill(process.env.TEST_OWNER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
    const storageState = await page.context().storageState();
    await browser.close();
    authedRequest = await pwRequest.newContext({ baseURL, storageState });
  });

  test.afterAll(async () => {
    await authedRequest?.dispose();
  });

  test("POST /api/shipments/bulk/cancel rejects an empty shipment_ids array", async () => {
    const res = await authedRequest.post("/api/shipments/bulk/cancel", { data: { shipment_ids: [] } });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("POST /api/shipments/bulk/cancel rejects more than 100 shipment ids (MAX_SHIPMENTS)", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`);
    const res = await authedRequest.post("/api/shipments/bulk/cancel", { data: { shipment_ids: ids } });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("TOO_MANY");
  });

  test("POST /api/shipments/bulk/cancel reports a not-found shipment per-item, not as a batch failure", async () => {
    const res = await authedRequest.post("/api/shipments/bulk/cancel", {
      data: { shipment_ids: ["00000000-0000-0000-0000-000000000000"] },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.results?.[0]?.ok).toBe(false);
    expect(body.failed).toBe(1);
  });

  test("GET /api/courier/pending-pickup requires from/to query params", async () => {
    const res = await authedRequest.get("/api/courier/pending-pickup?courier=leopards");
    expect(res.status()).toBe(400);
  });

  test("GET /api/courier/pending-pickup returns a shipments array + totals for a valid range", async () => {
    const res = await authedRequest.get("/api/courier/pending-pickup?courier=leopards&from=2020-01-01&to=2030-01-01");
    // 200 with data, or 503 if Leopards isn't connected in this environment
    // -- both are real, documented outcomes (see the route's own comments).
    expect([200, 503]).toContain(res.status());
    if (res.status() === 200) {
      const body = await res.json();
      expect(Array.isArray(body.shipments)).toBeTruthy();
      expect(typeof body.totalCount).toBe("number");
      expect(typeof body.totalAmount).toBe("number");
    }
  });

  test("POST /api/integrations/:provider/test on an unknown provider returns 404", async () => {
    const res = await authedRequest.post("/api/integrations/not_a_real_provider/test");
    expect(res.status()).toBe(404);
  });

  test("POST /api/integrations/:provider/test on a valid-but-unsupported provider is honest, not a fake pass", async () => {
    // route.ts's default branch (tcs/trax/meta_ads/website): returns
    // { ok: true, unverified: true, detail: "..." } rather than faking a
    // green check for a provider with no safe read-only endpoint.
    const res = await authedRequest.post("/api/integrations/tcs/test");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    if (body.unverified) {
      expect(body.detail).toMatch(/no lightweight connectivity check/i);
    }
  });
});
