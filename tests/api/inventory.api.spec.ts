import { test, expect, request as pwRequest } from "@playwright/test";

/**
 * Contract tests for POST /api/inventory/adjust.
 *
 * Payload shape and validation codes read directly from the real source
 * (never modified):
 *   apps/web/src/app/api/inventory/adjust/route.ts
 *   apps/web/src/app/(app)/inventory/inventory-tree.tsx ("Adjust stock" dialog)
 * Body: `{ variant_id, location_id, delta, reason }`. `reason` must be one
 * of @fabble/shared's INVENTORY_MOVEMENT_REASONS.
 */

test.describe("POST /api/inventory/adjust (unauthenticated)", () => {
  test("requires auth", async ({ request }) => {
    const res = await request.post("/api/inventory/adjust", {
      data: { variant_id: "x", location_id: "y", delta: 1, reason: "correction" },
    });
    expect(res.status()).toBe(401);
  });
});

test.describe("POST /api/inventory/adjust (authenticated)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (needs inventory.adjust) -- see tests/.env.example.",
  );

  let authedRequest: Awaited<ReturnType<typeof pwRequest.newContext>>;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    const page = await browser.newPage({ baseURL });
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.TEST_MANAGER_EMAIL!);
    await page.getByLabel("Password").fill(process.env.TEST_MANAGER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
    const storageState = await page.context().storageState();
    await browser.close();
    authedRequest = await pwRequest.newContext({ baseURL, storageState });
  });

  test.afterAll(async () => {
    await authedRequest?.dispose();
  });

  test("rejects a body missing variant_id/location_id", async () => {
    const res = await authedRequest.post("/api/inventory/adjust", {
      data: { delta: 1, reason: "correction" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("rejects delta === 0 (not a real adjustment)", async () => {
    const res = await authedRequest.post("/api/inventory/adjust", {
      data: { variant_id: "00000000-0000-0000-0000-000000000000", location_id: "00000000-0000-0000-0000-000000000000", delta: 0, reason: "correction" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("rejects a non-integer delta", async () => {
    const res = await authedRequest.post("/api/inventory/adjust", {
      data: { variant_id: "00000000-0000-0000-0000-000000000000", location_id: "00000000-0000-0000-0000-000000000000", delta: 1.5, reason: "correction" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("rejects a reason not in INVENTORY_MOVEMENT_REASONS", async () => {
    const res = await authedRequest.post("/api/inventory/adjust", {
      data: {
        variant_id: "00000000-0000-0000-0000-000000000000",
        location_id: "00000000-0000-0000-0000-000000000000",
        delta: 1,
        reason: "not_a_real_reason",
      },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
    expect(body.error?.message).toMatch(/reason/i);
  });

  test("a well-formed request against a non-existent variant/location does not 500", async () => {
    // Documents actual behavior for a not-found downstream RPC call rather
    // than assuming -- the important contract here is "no 500", not a
    // guessed status code.
    const res = await authedRequest.post("/api/inventory/adjust", {
      data: {
        variant_id: "00000000-0000-0000-0000-000000000000",
        location_id: "00000000-0000-0000-0000-000000000000",
        delta: 1,
        reason: "correction",
      },
    });
    expect(res.status()).toBeLessThan(500);
  });
});
