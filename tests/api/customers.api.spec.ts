import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for the Customers module. Real shapes read from source
 * (never modified):
 *   apps/web/src/app/api/customers/route.ts               (GET list -- no POST/create endpoint exists)
 *   apps/web/src/app/api/customers/[id]/route.ts           (GET, PATCH)
 *   apps/web/src/app/api/customers/[id]/whatsapp/route.ts  (GET, POST -- send WhatsApp)
 *   apps/web/src/app/api/customers/export/route.ts         (GET -- xlsx)
 *
 * Note: there is NO "create customer" or "delete customer" API in this
 * codebase at all -- confirmed by reading every route.ts under
 * apps/web/src/app/api/customers/**. Customers are created only as a side
 * effect of orders/inbound leads. This spec does not test a fabricated
 * create/delete flow because none exists.
 */

test.describe("Customers endpoints (unauthenticated)", () => {
  test("GET /api/customers requires auth", async ({ request }) => {
    const res = await request.get("/api/customers");
    expect(res.status()).toBe(401);
  });

  test("GET /api/customers/export requires auth", async ({ request }) => {
    const res = await request.get("/api/customers/export");
    expect(res.status()).toBe(401);
  });
});

// Uses TEST_MANAGER_*, not TEST_USER_*: GET /api/customers/export is guarded
// by `data.export` (owner/manager only -- packages/shared/src/rbac.ts), so a
// view-only account is correctly denied and the export spec failed on
// res.ok(). The plain list assertions in this block hold for a manager too.
test.describe("Customers endpoints (authenticated -- manager, needs data.export)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (needs data.export) -- see tests/.env.example.",
  );

  let authedRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    authedRequest = await loginAs(browser, baseURL, process.env.TEST_MANAGER_EMAIL!, process.env.TEST_MANAGER_PASSWORD!);
    await browser.close();
  });

  test.afterAll(async () => {
    await authedRequest?.dispose();
  });

  test("GET /api/customers returns a paginated list shape", async () => {
    const res = await authedRequest.get("/api/customers");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.customers)).toBeTruthy();
    expect(typeof body.total).toBe("number");
    expect(typeof body.page).toBe("number");
    expect(typeof body.pageSize).toBe("number");
  });

  test("GET /api/customers?risk=<invalid> is rejected", async () => {
    const res = await authedRequest.get("/api/customers?risk=not_a_real_risk");
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_RISK");
  });

  test("GET /api/customers/:id on a non-existent id returns 404", async () => {
    const res = await authedRequest.get("/api/customers/00000000-0000-0000-0000-000000000000");
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error?.code).toBe("NOT_FOUND");
  });

  test("GET /api/customers/export returns an xlsx binary, not JSON", async () => {
    const res = await authedRequest.get("/api/customers/export");
    expect(res.ok()).toBeTruthy();
    expect(res.headers()["content-type"] ?? "").toMatch(/spreadsheet|octet-stream/);
  });
});

test.describe("PATCH /api/customers/:id (manager -- customers.write)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (needs customers.write) -- see tests/.env.example.",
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

  test("rejects a body with no editable fields", async () => {
    const res = await managerRequest.patch("/api/customers/00000000-0000-0000-0000-000000000000", { data: {} });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
    expect(body.error?.message).toMatch(/no editable fields/i);
  });

  test("rejects an invalid cod_risk_score", async () => {
    const res = await managerRequest.patch("/api/customers/00000000-0000-0000-0000-000000000000", {
      data: { cod_risk_score: "extremely_risky" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
    expect(body.error?.message).toMatch(/low, medium, high, blocked/);
  });

  test("rejects tags that aren't an array of strings", async () => {
    const res = await managerRequest.patch("/api/customers/00000000-0000-0000-0000-000000000000", {
      data: { tags: "not-an-array" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("a well-formed update against a non-existent id returns 404, not 500", async () => {
    const res = await managerRequest.patch("/api/customers/00000000-0000-0000-0000-000000000000", {
      data: { notes: "qa audit probe" },
    });
    expect(res.status()).toBe(404);
  });
});

test.describe("POST /api/customers/:id/whatsapp (inbox.send)", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD (needs inbox.send) -- see tests/.env.example.",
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

  test("rejects a payload matching neither the 'body' nor 'template' union shape", async () => {
    const res = await managerRequest.post("/api/customers/00000000-0000-0000-0000-000000000000/whatsapp", {
      data: { message: "wrong field name" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });

  test("rejects an empty 'body' string", async () => {
    const res = await managerRequest.post("/api/customers/00000000-0000-0000-0000-000000000000/whatsapp", {
      data: { body: "" },
    });
    expect(res.status()).toBe(400);
    const responseBody = await res.json();
    expect(responseBody.error?.code).toBe("VALIDATION_ERROR");
  });

  test("a well-formed message against a non-existent customer returns 404, not 500", async () => {
    const res = await managerRequest.post("/api/customers/00000000-0000-0000-0000-000000000000/whatsapp", {
      data: { body: "QA audit probe -- please ignore." },
    });
    expect(res.status()).toBe(404);
  });
});
