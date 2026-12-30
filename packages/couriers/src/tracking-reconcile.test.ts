import { describe, expect, it, vi } from "vitest";
import { reconcileLeopardsPortalShipments } from "./leopards-reconcile";
import { reconcilePostExPortalShipments } from "./postex-reconcile";

function database(current: Record<string, unknown>) {
  const updates: Record<string, unknown>[] = [];
  const db = {
    from: vi.fn(() => {
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in"]) query[method] = vi.fn(() => query);
      query.update = vi.fn((value: Record<string, unknown>) => { updates.push(value); return query; });
      query.then = (resolve: (value: unknown) => void) => resolve({ data: updates.length ? null : [current], error: null });
      return query;
    }),
  };
  return { db: db as never, updates };
}

describe("courier reconciliation", () => {
  const settings = { fromDate: "2026-01-01", toDate: "2026-01-02", actor: "test" };
  const current = { id: "ship", order_id: "order", cn_number: "CN1", status: "in_transit", status_raw: "At origin", tracking_history: [] };

  it("retains new Leopards journey details even when the broad status stays in transit", async () => {
    const { db, updates } = database(current);
    const client = { getLastStatusByDateRange: vi.fn().mockResolvedValue([
      { cnNumber: "CN1", status: "in_transit", statusKnown: true, statusRaw: "Arrived at destination city", deliveryDate: null },
    ]) } as never;
    const result = await reconcileLeopardsPortalShipments(db, db, client, settings);
    expect(result.updated).toBe(1);
    expect(updates[0]).toMatchObject({ status_raw: "Arrived at destination city", tracking_history: [expect.objectContaining({ status: "in_transit", statusRaw: "Arrived at destination city" })] });
    expect(updates[0]).not.toHaveProperty("status");
  });

  it("keeps a verified PostEx status when the latest raw status is unknown", async () => {
    const { db, updates } = database(current);
    const client = { listOrders: vi.fn().mockResolvedValue([
      { trackingNumber: "CN1", status: "in_transit", statusKnown: false, statusRaw: "A new status" },
    ]) } as never;
    const result = await reconcilePostExPortalShipments(db, db, client, settings);
    expect(result.error).toContain("could not be recognized");
    expect(updates[0]).toMatchObject({ status_raw: "A new status" });
    expect(updates[0]).not.toHaveProperty("status");
  });

  it("repairs a missing delivery date when PostEx supplies it later", async () => {
    const { db, updates } = database({ ...current, status: "delivered", status_raw: "Delivered", delivered_at: null });
    const client = { listOrders: vi.fn().mockResolvedValue([
      { trackingNumber: "CN1", status: "delivered", statusKnown: true, statusRaw: "Delivered", deliveryDate: "2026-01-02" },
    ]) } as never;
    const result = await reconcilePostExPortalShipments(db, db, client, settings);
    expect(result.updated).toBe(1);
    expect(updates[0]).toMatchObject({ delivered_at: "2026-01-02T00:00:00.000Z" });
    expect(updates[0]).not.toHaveProperty("status");
  });

  it("does not overwrite an existing delivery date", async () => {
    const { db, updates } = database({ ...current, status: "delivered", status_raw: "Delivered", delivered_at: "2026-01-01T00:00:00.000Z" });
    const client = { listOrders: vi.fn().mockResolvedValue([
      { trackingNumber: "CN1", status: "delivered", statusKnown: true, statusRaw: "Delivered", deliveryDate: "2026-01-02" },
    ]) } as never;
    const result = await reconcilePostExPortalShipments(db, db, client, settings);
    expect(result.updated).toBe(0);
    expect(updates).toHaveLength(0);
  });
});
