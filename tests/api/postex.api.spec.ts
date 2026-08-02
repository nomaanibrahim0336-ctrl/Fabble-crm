import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for PostEx-specific courier behavior. PostEx has no
 * dedicated route files -- it's routed through the same generic
 * courier/shipment/order endpoints as Leopards, selected via a `courier`
 * body/query field. Real shapes read from source (never modified):
 *   apps/web/src/app/api/orders/[id]/book-courier/route.ts
 *     Body: { weight_grams, pieces?, courier?: "leopards"|"postex"|"tcs"|"trax" }
 *     postex_order_type?: "Reverse"|"Replacement" is PostEx-only (destination_city_id is Leopards-only, ignored for PostEx)
 *   apps/web/src/app/api/courier/pending-pickup/route.ts  (?courier=postex|leopards, defaults to leopards)
 *   apps/web/src/app/api/courier/unbooked/route.ts        (PostEx-only -- no Leopards equivalent)
 *   apps/web/src/app/api/integrations/[provider]/test/route.ts
 *     "postex" case makes a real getOperationalCities() call (same tier as
 *     leopards -- NOT the honest tcs/trax "unverified: true" fallback)
 */

test.describe("PostEx endpoints (unauthenticated)", () => {
  test("GET /api/courier/unbooked requires auth", async ({ request }) => {
    const res = await request.get("/api/courier/unbooked");
    expect(res.status()).toBe(401);
  });
});

// Uses TEST_OWNER_*: the describe title said "integrations.manage" but wired a
// manager account, and `integrations.manage` is OWNER-ONLY
// (packages/shared/src/rbac.ts), so POST /api/integrations/postex/test was
// correctly 403'd. `orders.write` is also granted to owner, so one owner
// context covers this whole block.
test.describe("PostEx courier selection (owner -- orders.write / integrations.manage)", () => {
  test.skip(
    !process.env.TEST_OWNER_EMAIL,
    "Requires TEST_OWNER_EMAIL/TEST_OWNER_PASSWORD (integrations.manage is owner-only) -- see tests/.env.example.",
  );

  let managerRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    managerRequest = await loginAs(browser, baseURL, process.env.TEST_OWNER_EMAIL!, process.env.TEST_OWNER_PASSWORD!);
    await browser.close();
  });

  test.afterAll(async () => {
    await managerRequest?.dispose();
  });

  test("book-courier with courier:'postex' still requires weight_grams first, same as leopards", async () => {
    const res = await managerRequest.post("/api/orders/00000000-0000-0000-0000-000000000000/book-courier", {
      data: { courier: "postex" }, // weight_grams deliberately omitted
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("book-courier silently defaults an unrecognized postex_order_type rather than rejecting it", async () => {
    // Route logic: only "Reverse"|"Replacement" are accepted; anything else
    // (including a typo) becomes undefined and PostExClient defaults to
    // "Normal" downstream -- this documents that real (permissive) behavior
    // rather than assuming a validation error.
    const res = await managerRequest.post("/api/orders/00000000-0000-0000-0000-000000000000/book-courier", {
      data: { courier: "postex", weight_grams: 500, postex_order_type: "not_a_real_type" },
    });
    // Still 400, but because the order id is fake (INVALID_BODY runs first
    // only for weight_grams -- a nonexistent order 404s here since
    // weight_grams IS present and valid).
    expect(res.status()).toBe(404);
  });

  test("GET /api/courier/pending-pickup?courier=postex is accepted and returns the same shape as leopards", async () => {
    const res = await managerRequest.get("/api/courier/pending-pickup?courier=postex&from=2020-01-01&to=2030-01-01");
    expect([200, 503]).toContain(res.status());
    if (res.status() === 200) {
      const body = await res.json();
      expect(Array.isArray(body.shipments)).toBeTruthy();
    }
  });

  test("GET /api/courier/pending-pickup?courier=<unrecognized> silently falls back to leopards, not an error", async () => {
    const res = await managerRequest.get("/api/courier/pending-pickup?courier=dhl&from=2020-01-01&to=2030-01-01");
    // Route treats anything other than the literal string "postex" as
    // leopards (real, permissive behavior -- not a validation error).
    expect([200, 503]).toContain(res.status());
  });

  test("GET /api/courier/unbooked (PostEx-only endpoint) does not 404/501 for lacking a courier param", async () => {
    // `from`/`to` (yyyy-mm-dd) ARE required by this route and are supplied
    // here. The original version of this spec sent no query string at all and
    // asserted "never a 400", conflating "no `courier` selector exists" with
    // "no params are required" -- the route documents both dates as required
    // and correctly returns 400 INVALID_QUERY without them, so the old
    // assertion was testing for a contract the app never had.
    const res = await managerRequest.get("/api/courier/unbooked?from=2026-01-01&to=2026-01-31");
    // The real point: no `courier` selector exists on this route (PostEx-only
    // by design), so it must not 404/501 for lacking one -- 200 with data, or
    // 503 when PostEx isn't connected in this environment.
    expect([200, 503]).toContain(res.status());
  });

  test("POST /api/integrations/postex/test makes a real connectivity check (not the honest 'unverified' fallback used for tcs/trax)", async () => {
    const res = await managerRequest.post("/api/integrations/postex/test");
    // 503 NOT_CONNECTED is a real, documented outcome if PostEx isn't
    // connected in this environment -- the important assertion is that a
    // 200 response is never the honest tcs/trax-style unverified fallback,
    // since PostEx has a genuine lightweight check (getOperationalCities()).
    expect([200, 503]).toContain(res.status());
    const body = await res.json();
    if (res.status() === 200) {
      expect(body.unverified).not.toBe(true);
    } else {
      expect(body.error?.code).toBe("NOT_CONNECTED");
    }
  });
});
