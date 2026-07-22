import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for Automations. Real shapes read from source (never
 * modified):
 *   apps/web/src/app/api/automations/route.ts            (GET, POST -- automations.edit)
 *   apps/web/src/app/api/automations/[id]/route.ts        (PATCH, DELETE -- automations.edit)
 *   apps/web/src/app/api/automations/[id]/runs/route.ts    (GET -- view; no POST, runs are worker-written only)
 */

test.describe("Automations endpoints (unauthenticated)", () => {
  test("GET /api/automations requires auth", async ({ request }) => {
    const res = await request.get("/api/automations");
    expect(res.status()).toBe(401);
  });

  test("POST /api/automations requires auth", async ({ request }) => {
    const res = await request.post("/api/automations", { data: {} });
    expect(res.status()).toBe(401);
  });
});

test.describe("GET /api/automations (view role)", () => {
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

  test("returns a rules list shape", async () => {
    const res = await authedRequest.get("/api/automations");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.rules)).toBeTruthy();
  });

  test("GET /api/automations/:id/runs on a non-existent rule returns an empty list, not a 404 (route has no existence check)", async () => {
    const res = await authedRequest.get("/api/automations/00000000-0000-0000-0000-000000000000/runs");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.runs)).toBeTruthy();
    expect(body.runs.length).toBe(0);
  });

  test("a view-only account is denied POST /api/automations (automations.edit)", async () => {
    const res = await authedRequest.post("/api/automations", {
      data: { name: "QA probe", trigger: "order.created", actions: [{ type: "add_tag", tag: "qa" }] },
    });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error?.code).toBe("FORBIDDEN");
  });
});

test.describe("Automations mutations (manager -- automations.edit)", () => {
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

  test("POST rejects a body with an invalid trigger", async () => {
    const res = await managerRequest.post("/api/automations", {
      data: { name: "QA probe", trigger: "not_a_real_trigger", actions: [{ type: "add_tag", tag: "qa" }] },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("POST rejects an empty actions array", async () => {
    const res = await managerRequest.post("/api/automations", {
      data: { name: "QA probe", trigger: "order.created", actions: [] },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("POST rejects a missing name", async () => {
    const res = await managerRequest.post("/api/automations", {
      data: { trigger: "order.created", actions: [{ type: "add_tag", tag: "qa" }] },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("PATCH rejects an empty body ('No fields provided.')", async () => {
    const res = await managerRequest.patch("/api/automations/00000000-0000-0000-0000-000000000000", { data: {} });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
    expect(body.error?.message).toMatch(/no fields provided/i);
  });

  test("PATCH on a non-existent rule returns 404", async () => {
    const res = await managerRequest.patch("/api/automations/00000000-0000-0000-0000-000000000000", {
      data: { is_active: false },
    });
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error?.code).toBe("NOT_FOUND");
  });

  test("DELETE on a non-existent rule still returns ok:true (Supabase delete with no match is not an error)", async () => {
    const res = await managerRequest.delete("/api/automations/00000000-0000-0000-0000-000000000000");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.ok).toBe(true);
  });
});
