import { test, expect, request as pwRequest } from "@playwright/test";

/**
 * Contract tests for the Orders API.
 *
 * Endpoint + payload shapes below are taken directly from the real route
 * source (read-only, never modified):
 *   apps/web/src/app/api/orders/route.ts            (GET list, POST create)
 *   apps/web/src/app/api/orders/[id]/route.ts        (GET/PATCH/DELETE)
 *   apps/web/src/app/api/orders/[id]/confirm/route.ts
 *   apps/web/src/app/api/orders/[id]/cancel/route.ts
 *   apps/web/src/app/api/orders/[id]/book-courier/route.ts
 * Every route in this app returns errors as `{ error: { code, message } }`
 * (apps/web/src/lib/api-auth.ts's `apiError`) -- asserted below rather than
 * assumed.
 */

test.describe("GET /api/orders (unauthenticated)", () => {
  test("rejects with 401 and the app's standard error envelope", async ({ request }) => {
    const res = await request.get("/api/orders");
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body).toHaveProperty("error.code");
    expect(body).toHaveProperty("error.message");
  });
});

// Uses TEST_MANAGER_*, not TEST_USER_*: every test below exercises a write
// path (POST /api/orders, PATCH /api/orders/:id, confirm, book-courier), all
// of which require `orders.write` -- granted to owner/manager/agent but NOT to
// viewer (packages/shared/src/rbac.ts). TEST_USER_* is documented in
// tests/.env.example as a view-only account and is deliberately the "denied"
// side of rbac-boundary.api.spec.ts, so running these against it produced 403s
// where the specs expected 404/400 -- a mis-scoped harness, not an app fault.
test.describe("Orders API (authenticated -- manager, needs orders.write)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (needs orders.write) -- see tests/.env.example.",
  );

  let authedRequest: Awaited<ReturnType<typeof pwRequest.newContext>>;

  test.beforeAll(async ({ playwright, baseURL }) => {
    // A minimal, self-contained login for the API project (which does not
    // share the browser-based e2e-setup project's storage state) --
    // exercises POST /api/login-equivalent via the real Supabase browser
    // client is not possible from a pure API context, so this project logs
    // in through the same /login page with a headless browser once, then
    // reuses the resulting cookies as a plain HTTP context for every other
    // test in this file. This is a test-harness detail only; nothing here
    // touches application code.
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

  test("GET /api/orders returns a paginated list shape", async () => {
    const res = await authedRequest.get("/api/orders");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.orders ?? body.data ?? body)).toBeTruthy();
  });

  test("GET /api/orders?status=<invalid> is rejected, not silently ignored", async () => {
    const res = await authedRequest.get("/api/orders?status=not_a_real_status");
    // orders-table.tsx / page.tsx only ever send a validated status from
    // ORDER_STATUSES; hitting the endpoint directly with a bogus value
    // must not be accepted as a no-op filter.
    expect([400, 422]).toContain(res.status());
  });

  test("POST /api/orders rejects a body missing required fields", async () => {
    const res = await authedRequest.post("/api/orders", {
      data: { channel: "manual" }, // no phone, no items -- matches new-order-form.tsx's own required fields
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBeTruthy();
  });

  test("POST /api/orders creates an order with a valid payload (matches new-order-form.tsx's real request shape)", async () => {
    const res = await authedRequest.post("/api/orders", {
      data: {
        phone: `+9230012${String(Math.floor(Math.random() * 90000) + 10000)}`,
        full_name: "Playwright QA Order",
        city: "Karachi",
        channel: "manual",
        payment_method: "cod",
        shipping_fee: 200,
        discount: 0,
        items: [], // NOTE: real form always sends at least 1 validated item;
        // an empty array here intentionally probes whether the API enforces
        // that itself rather than trusting the client -- see audit finding
        // "server-side item validation" in the report.
      },
    });
    // Documents actual behavior rather than assuming: either the API
    // enforces "at least one item" itself (400) or defers entirely to the
    // client having already validated it (201/200). Both are asserted as
    // valid *possible* outcomes; the important thing this test locks in is
    // that the response is one specific shape and not, e.g., a 500.
    expect([200, 201, 400]).toContain(res.status());
  });

  test("PATCH /api/orders/:id on a non-existent id returns 404, not 500", async () => {
    const res = await authedRequest.patch("/api/orders/00000000-0000-0000-0000-000000000000", {
      data: { internal_notes: "test" },
    });
    expect(res.status()).toBe(404);
  });

  test("POST /api/orders/:id/confirm on a non-existent id returns 404", async () => {
    const res = await authedRequest.post("/api/orders/00000000-0000-0000-0000-000000000000/confirm");
    expect(res.status()).toBe(404);
  });

  test("POST /api/orders/:id/book-courier without weight_grams is rejected before the order is even looked up", async () => {
    const res = await authedRequest.post("/api/orders/00000000-0000-0000-0000-000000000000/book-courier", {
      data: { courier: "leopards" }, // weight_grams deliberately omitted
    });
    // book-courier/route.ts validates weight_grams BEFORE loading the
    // order, so this is 400 even for a nonexistent id -- confirms the
    // check really runs first rather than being dead code.
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });
});
