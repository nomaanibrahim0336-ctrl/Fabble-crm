import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * Contract tests for Conversations/Inbox. Real shapes read from source
 * (never modified):
 *   apps/web/src/app/api/conversations/route.ts                  (GET list)
 *   apps/web/src/app/api/conversations/[id]/route.ts              (PATCH)
 *   apps/web/src/app/api/conversations/[id]/messages/route.ts     (GET, POST)
 *   apps/web/src/app/api/canned-responses/route.ts                (GET, POST)
 *
 * POST .../messages accepts exactly ONE of three strict-object shapes:
 * { body }, { note }, or { template: {...} } -- unknown/extra keys are
 * rejected by zod's strictObject, not silently ignored.
 */

test.describe("Conversations endpoints (unauthenticated)", () => {
  test("GET /api/conversations requires auth", async ({ request }) => {
    const res = await request.get("/api/conversations");
    expect(res.status()).toBe(401);
  });

  test("GET /api/canned-responses requires auth", async ({ request }) => {
    const res = await request.get("/api/canned-responses");
    expect(res.status()).toBe(401);
  });
});

test.describe("Conversations endpoints (authenticated -- view)", () => {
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

  test("GET /api/conversations returns a paginated list shape", async () => {
    const res = await authedRequest.get("/api/conversations");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.conversations)).toBeTruthy();
    expect(typeof body.total).toBe("number");
  });

  test("GET /api/conversations?status=<invalid> is rejected", async () => {
    const res = await authedRequest.get("/api/conversations?status=archived_forever");
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_STATUS");
  });

  test("GET /api/conversations?channel=<invalid> is rejected", async () => {
    const res = await authedRequest.get("/api/conversations?channel=carrier_pigeon");
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_CHANNEL");
  });

  test("GET /api/conversations/:id/messages on a non-existent id returns 404", async () => {
    const res = await authedRequest.get("/api/conversations/00000000-0000-0000-0000-000000000000/messages");
    expect(res.status()).toBe(404);
  });

  test("GET /api/canned-responses returns a list shape", async () => {
    const res = await authedRequest.get("/api/canned-responses");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.canned_responses)).toBeTruthy();
  });
});

test.describe("Message sending (manager -- inbox.send)", () => {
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

  test("POST .../messages rejects a payload with an unrecognized top-level key (strictObject)", async () => {
    const res = await managerRequest.post("/api/conversations/00000000-0000-0000-0000-000000000000/messages", {
      data: { text: "wrong field name -- schema only accepts body|note|template" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(["VALIDATION_ERROR", "INVALID_JSON"]).toContain(body.error?.code);
  });

  test("POST .../messages rejects an empty 'body' string", async () => {
    const res = await managerRequest.post("/api/conversations/00000000-0000-0000-0000-000000000000/messages", {
      data: { body: "" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });

  test("POST .../messages with a valid 'note' against a non-existent conversation returns 404, not 500", async () => {
    const res = await managerRequest.post("/api/conversations/00000000-0000-0000-0000-000000000000/messages", {
      data: { note: "QA audit probe -- please ignore." },
    });
    expect(res.status()).toBe(404);
  });

  test("PATCH /api/conversations/:id rejects an out-of-enum status", async () => {
    const res = await managerRequest.patch("/api/conversations/00000000-0000-0000-0000-000000000000", {
      data: { status: "archived" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("PATCH /api/conversations/:id rejects unread_count values other than 0", async () => {
    const res = await managerRequest.patch("/api/conversations/00000000-0000-0000-0000-000000000000", {
      data: { unread_count: 5 },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("INVALID_BODY");
  });

  test("POST /api/canned-responses rejects a body missing required fields", async () => {
    const res = await managerRequest.post("/api/canned-responses", { data: { title: "Missing body field" } });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });
});
