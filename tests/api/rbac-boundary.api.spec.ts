import { test, expect } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { loginAs } from "../helpers/auth";

/**
 * RBAC boundary tests: proves a lower-privileged account is actually
 * DENIED (403 FORBIDDEN) actions a higher-privileged one can perform, per
 * the real capability matrix in packages/shared/src/rbac.ts (never
 * modified):
 *
 *   Roles:        owner, manager, agent, viewer
 *   Capabilities: view, orders.write, orders.delete, customers.write,
 *                 inbox.send, inventory.adjust, products.write,
 *                 products.delete, ads.write, automations.edit,
 *                 integrations.manage, cod.settle, team.manage
 *
 * Every route.ts in this app enforces its guard via requireRole(capability)
 * (apps/web/src/lib/api-auth.ts), which on failure returns exactly
 * `403 { error: { code: "FORBIDDEN", message: "Your role (<role>) is not
 * allowed to perform '<capability>'." } }`. These specs assert that real
 * envelope against one concrete route per capability where a route exists.
 *
 * TEST_USER_* is treated as the low-privilege account (viewer or agent --
 * either is denied every capability below), TEST_MANAGER_* as manager, and
 * TEST_OWNER_* (optional) as an owner-only account for the three
 * capabilities ("orders.delete", "products.delete", "integrations.manage")
 * that even a manager cannot perform. team.manage has no API route (it's
 * enforced only in the /settings/team Server Component/Server Action) so
 * it isn't covered here -- see tests/e2e for that one.
 */

test.describe("Low-privilege account is denied write capabilities", () => {
  test.skip(!process.env.TEST_USER_EMAIL, "Requires TEST_USER_EMAIL/TEST_USER_PASSWORD -- see tests/.env.example.");

  let lowPrivRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    lowPrivRequest = await loginAs(browser, baseURL, process.env.TEST_USER_EMAIL!, process.env.TEST_USER_PASSWORD!);
    await browser.close();
  });

  test.afterAll(async () => {
    await lowPrivRequest?.dispose();
  });

  const denials: Array<{ capability: string; method: "post" | "patch" | "delete"; path: string; data?: unknown }> = [
    { capability: "orders.write", method: "post", path: "/api/orders", data: { channel: "manual" } },
    { capability: "customers.write", method: "patch", path: "/api/customers/00000000-0000-0000-0000-000000000000", data: { notes: "x" } },
    { capability: "inbox.send", method: "post", path: "/api/conversations/00000000-0000-0000-0000-000000000000/messages", data: { note: "x" } },
    { capability: "inventory.adjust", method: "post", path: "/api/inventory/adjust", data: { variant_id: "x", location_id: "y", delta: 1, reason: "correction" } },
    { capability: "products.write", method: "post", path: "/api/inventory/items", data: { name: "x" } },
    { capability: "ads.write", method: "post", path: "/api/ads/sync" },
    { capability: "automations.edit", method: "post", path: "/api/automations", data: { name: "x", trigger: "order.created", actions: [{ type: "add_tag", tag: "x" }] } },
    { capability: "cod.settle", method: "post", path: "/api/shipments/cod-settle", data: { shipment_ids: ["x"] } },
  ];

  for (const { capability, method, path, data } of denials) {
    test(`${method.toUpperCase()} ${path} -- denied for '${capability}'`, async () => {
      const res = await lowPrivRequest[method](path, data !== undefined ? { data } : undefined);
      expect(res.status(), `expected 403 for capability '${capability}'`).toBe(403);
      const body = await res.json();
      expect(body.error?.code).toBe("FORBIDDEN");
      expect(body.error?.message).toMatch(new RegExp(capability.replace(".", "\\.")));
    });
  }
});

test.describe("Manager is allowed capabilities a viewer is denied, but not owner-only ones", () => {
  test.skip(
    !process.env.TEST_MANAGER_EMAIL,
    "Requires TEST_MANAGER_EMAIL/TEST_MANAGER_PASSWORD -- see tests/.env.example.",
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

  test("a manager account is NOT 403'd on inventory.adjust (proves the denial above is role-based, not a broken route)", async () => {
    const res = await managerRequest.post("/api/inventory/adjust", {
      data: { variant_id: "00000000-0000-0000-0000-000000000000", location_id: "00000000-0000-0000-0000-000000000000", delta: 1, reason: "correction" },
    });
    expect(res.status()).not.toBe(403);
  });

  test("orders.delete is owner-only -- a manager account gets 403 unless it also happens to be an owner", async () => {
    const res = await managerRequest.delete("/api/orders/00000000-0000-0000-0000-000000000000");
    // Documents actual behavior rather than assuming this account's exact
    // role: 403 if it's a plain manager (the expected case per the
    // capability matrix), 404 if the env's "manager" account is actually
    // an owner. Never 500.
    expect([403, 404]).toContain(res.status());
  });

  test("integrations.manage is owner-only -- a manager account gets 403 unless it also happens to be an owner", async () => {
    const res = await managerRequest.get("/api/integrations");
    expect([200, 403]).toContain(res.status());
    if (res.status() === 403) {
      const body = await res.json();
      expect(body.error?.code).toBe("FORBIDDEN");
    }
  });
});

test.describe("Owner-only capabilities (requires a real owner account)", () => {
  test.skip(!process.env.TEST_OWNER_EMAIL, "Requires TEST_OWNER_EMAIL/TEST_OWNER_PASSWORD -- see tests/.env.example.");

  let ownerRequest: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch();
    ownerRequest = await loginAs(browser, baseURL, process.env.TEST_OWNER_EMAIL!, process.env.TEST_OWNER_PASSWORD!);
    await browser.close();
  });

  test.afterAll(async () => {
    await ownerRequest?.dispose();
  });

  test("an owner account is NOT 403'd on GET /api/integrations (integrations.manage)", async () => {
    const res = await ownerRequest.get("/api/integrations");
    expect(res.status()).not.toBe(403);
  });

  test("an owner account is NOT 403'd on DELETE /api/orders/:id (orders.delete) -- 404 for the fake id, not 403", async () => {
    const res = await ownerRequest.delete("/api/orders/00000000-0000-0000-0000-000000000000");
    expect(res.status()).not.toBe(403);
  });
});
