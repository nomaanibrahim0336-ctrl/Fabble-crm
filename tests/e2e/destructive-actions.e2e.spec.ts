import { test, expect } from "@playwright/test";

/**
 * Real, completed destructive-action tests -- unlike the earlier
 * dialog-open-only specs (order-actions.tsx's "Delete order"/inventory's
 * "Delete item"), these actually click through to completion. This is safe
 * here because the fixtures are created by the test itself via the real
 * API (not pre-existing data), so destroying them causes no real damage:
 *   apps/web/src/app/api/inventory/items/route.ts  (POST -- creates a
 *     manually-managed product/variant, only needs { title, price })
 *   apps/web/src/app/api/orders/route.ts            (POST -- needs a real
 *     variant_id, which the inventory item creation above provides)
 *
 * Requires TEST_OWNER_* since both orders.delete and products.delete are
 * owner-only capabilities (packages/shared/src/rbac.ts) -- a manager
 * account would correctly get 403 on these, which is not what this spec is
 * testing.
 */

test.describe("Destructive actions actually complete (owner)", () => {
  test.skip(!process.env.TEST_OWNER_EMAIL, "Requires TEST_OWNER_EMAIL/TEST_OWNER_PASSWORD (orders.delete/products.delete are owner-only) -- see tests/.env.example.");

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(process.env.TEST_OWNER_EMAIL!);
    await page.getByLabel("Password").fill(process.env.TEST_OWNER_PASSWORD!);
    await page.getByRole("button", { name: /log in|sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
  });

  test("'Delete item' on a real inventory fixture actually removes it, not just opens the dialog", async ({ page }) => {
    const title = `QA E2E destructible item ${Date.now()}`;
    const createRes = await page.request.post("/api/inventory/items", { data: { title, price: 100 } });
    test.skip(!createRes.ok(), "Could not create a test fixture (products.write not granted or route unavailable).");
    const { variant_id } = await createRes.json();

    // inventory-tree.tsx's row-level "Delete" button is the real trigger
    // (there's no delete action on the per-variant detail page). Filtering
    // by ?q= (a real, supported search param -- inventory/page.tsx) avoids
    // the fixture being buried past PAGE_SIZE=15 by the urgency sort.
    await page.goto(`/inventory?q=${encodeURIComponent(title)}`);
    const deleteBtn = page.getByTestId(`inventory-delete-${variant_id}`);
    await deleteBtn.scrollIntoViewIfNeeded();
    await deleteBtn.click();

    const confirmBtn = page.getByTestId("inventory-delete-confirm-button");
    await expect(confirmBtn).toBeVisible();
    // waitForResponse, NOT waitForRequest: the latter resolves as soon as the
    // request is *dispatched*, so the reload below raced the server and the
    // row was still there -- this spec failed on its first real run with
    // "toHaveCount(0) ... Received: 1" purely because of that race. The app
    // itself is correct: DELETE soft-deletes (sets variants.deleted_at, and
    // cascades to the product when its last variant goes), /inventory is
    // `force-dynamic`, and its query filters `.is("deleted_at", null)`.
    const [deleteResponse] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/inventory/items/") && res.request().method() === "DELETE",
      ),
      confirmBtn.click(),
    ]);
    expect(deleteResponse.status(), "the DELETE must actually succeed server-side").toBe(200);

    // Real completion check: reload the filtered list and confirm the row
    // is gone, not just that the dialog closed.
    await page.goto(`/inventory?q=${encodeURIComponent(title)}`);
    await expect(page.getByTestId(`inventory-delete-${variant_id}`)).toHaveCount(0);
  });

  test("'Delete order' on a real order fixture actually deletes it and redirects to /orders", async ({ page }) => {
    const itemTitle = `QA E2E order-fixture item ${Date.now()}`;
    const itemRes = await page.request.post("/api/inventory/items", { data: { title: itemTitle, price: 500 } });
    test.skip(!itemRes.ok(), "Could not create a supporting inventory fixture.");
    const { variant_id } = await itemRes.json();

    const orderRes = await page.request.post("/api/orders", {
      data: {
        phone: `+9230012${String(Math.floor(Math.random() * 90000) + 10000)}`,
        full_name: "QA E2E Destructible Order",
        channel: "manual",
        payment_method: "cod",
        shipping_fee: 0,
        discount: 0,
        items: [{ variant_id, quantity: 1 }],
      },
    });
    test.skip(!orderRes.ok(), "Could not create an order fixture.");
    const { order } = await orderRes.json();

    await page.goto(`/orders/${order.id}`);
    const deleteBtn = page.getByTestId("order-delete-button");
    test.skip(!(await deleteBtn.isVisible().catch(() => false)), "orders.delete not granted, or order isn't in a deletable status.");
    await deleteBtn.click();

    const confirmBtn = page.getByTestId("order-delete-confirm-button");
    await expect(confirmBtn).toBeVisible();
    const [deleteRequest] = await Promise.all([
      page.waitForRequest((req) => req.url().endsWith(`/api/orders/${order.id}`) && req.method() === "DELETE"),
      confirmBtn.click(),
    ]);
    expect(deleteRequest.method()).toBe("DELETE");

    // Real completion check: order-actions.tsx does router.push("/orders")
    // on success -- confirm the redirect actually happened.
    await page.waitForURL(/\/orders$/, { timeout: 10_000 });

    // This is a SOFT delete (route.ts:337 sets `deleted_at`, doesn't drop
    // the row) -- GET /api/orders/:id has no deleted_at filter (only the
    // LIST route does, route.ts:66 `.is("deleted_at", null)`), so it still
    // returns 200. The real, verified completion signal is deleted_at
    // being set, not a 404 -- asserting 404 here would be exactly the kind
    // of unverified guess this audit's "no fake stuff" rule forbids.
    const getRes = await page.request.get(`/api/orders/${order.id}`);
    expect(getRes.ok()).toBeTruthy();
    const getBody = await getRes.json();
    expect(getBody.order.deleted_at).not.toBeNull();

    // And confirm it's excluded from the default (non-deleted) list.
    const listRes = await page.request.get("/api/orders");
    const listBody = await listRes.json();
    const stillListed = (listBody.orders ?? []).some((o: { id: string }) => o.id === order.id);
    expect(stillListed).toBe(false);
  });
});
