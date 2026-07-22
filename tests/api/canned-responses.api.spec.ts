import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for Canned Responses. Previously an orphaned endpoint
 * (DELETE /api/canned-responses/[id] had zero UI trigger anywhere in the
 * codebase -- a confirmed finding in the Wiring Audit Report). A real
 * management page now exists at /settings/canned-responses
 * (apps/web/src/app/(app)/settings/canned-responses/), wired to the
 * existing routes -- no route.ts changes were needed, only the missing UI.
 *   apps/web/src/app/api/canned-responses/route.ts        (GET -- view; POST -- inbox.send)
 *   apps/web/src/app/api/canned-responses/[id]/route.ts   (DELETE -- inbox.send; no PATCH exists)
 */

test.describe("Canned responses endpoints (unauthenticated)", () => {
  test("DELETE /api/canned-responses/:id requires auth", async ({ request }) => {
    const res = await request.delete("/api/canned-responses/00000000-0000-0000-0000-000000000000");
    expect(res.status()).toBe(401);
  });
});

test.describe("Canned responses mutations (manager -- inbox.send)", () => {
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

  test("full lifecycle: create via POST, see it in GET, delete via DELETE, confirm it's gone", async () => {
    const title = `QA audit probe ${Date.now()}`;
    const createRes = await managerRequest.post("/api/canned-responses", {
      data: { title, body: "Automated test canned response -- safe to delete.", language: "en" },
    });
    expect(createRes.ok()).toBeTruthy();
    const created = await createRes.json();
    const id = created.canned_response?.id;
    expect(id).toBeTruthy();

    const listRes = await managerRequest.get("/api/canned-responses");
    const list = await listRes.json();
    expect(list.canned_responses.some((c: { id: string }) => c.id === id)).toBe(true);

    const deleteRes = await managerRequest.delete(`/api/canned-responses/${id}`);
    expect(deleteRes.ok()).toBeTruthy();
    const deleteBody = await deleteRes.json();
    expect(deleteBody.ok).toBe(true);

    const listAfter = await managerRequest.get("/api/canned-responses");
    const listAfterBody = await listAfter.json();
    expect(listAfterBody.canned_responses.some((c: { id: string }) => c.id === id)).toBe(false);
  });

  test("DELETE on a non-existent id still returns ok:true (Supabase delete with no match is not an error)", async () => {
    const res = await managerRequest.delete("/api/canned-responses/00000000-0000-0000-0000-000000000000");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.ok).toBe(true);
  });
});
