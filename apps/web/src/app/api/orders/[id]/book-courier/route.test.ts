import { describe, expect, it, vi, beforeEach } from "vitest";

const requireRoleMock = vi.fn();
vi.mock("@/lib/api-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-auth")>("@/lib/api-auth");
  return { ...actual, requireRole: (...a: unknown[]) => requireRoleMock(...a) };
});

const createClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClientMock() }));

const bookCourierShipment = vi.fn();
vi.mock("@fabble/couriers", async () => {
  const actual = await vi.importActual<typeof import("@fabble/couriers")>("@fabble/couriers");
  return { ...actual, bookCourierShipment: (...a: unknown[]) => bookCourierShipment(...a) };
});

const insertAuditLog = vi.fn();
vi.mock("@/lib/integrations", () => ({ insertAuditLog: (...a: unknown[]) => insertAuditLog(...a) }));

const enqueueAutomationTrigger = vi.fn();
vi.mock("@/lib/queue", () => ({ enqueueAutomationTrigger: (...a: unknown[]) => enqueueAutomationTrigger(...a) }));

const { POST } = await import("./route");

const authedCheck = { ok: true, auth: { user: { id: "u1" }, profile: { id: "u1", role: "owner", is_active: true } } };

/** Thenable + fluent query-builder mock matching Supabase-js's shape. */
function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "insert", "update"]) b[method] = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.single = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

const packedOrder = {
  id: "order-1",
  order_number: "HUB-1001",
  status: "packed",
  total: 1500,
  payment_method: "cod",
  shipping_name: "Ali",
  shipping_phone: "+923001234567",
  shipping_address: "123 Street",
  shipping_city: "Karachi",
};

function req(body: unknown) {
  return new Request("http://x/api/orders/order-1/book-courier", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue(authedCheck);
  createClientMock.mockReset();
  bookCourierShipment.mockReset();
  insertAuditLog.mockReset().mockResolvedValue(undefined);
  enqueueAutomationTrigger.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/orders/:id/book-courier — shipment-insert failure", () => {
  it("persists the courier's real CN to audit_log before returning 500, so it isn't lost", async () => {
    const orderSelect = builder({ data: packedOrder, error: null });
    const claimUpdate = builder({ data: { ...packedOrder, status: "booked" }, error: null });
    const shipmentInsert = builder({ data: null, error: { message: "connection reset" } });
    const supabase = { from: vi.fn().mockReturnValueOnce(orderSelect).mockReturnValueOnce(claimUpdate).mockReturnValueOnce(shipmentInsert) };
    createClientMock.mockReturnValue(supabase);
    bookCourierShipment.mockResolvedValue({ cnNumber: "CN999", labelUrl: "https://example.com/label.pdf" });

    const res = await POST(req({ weight_grams: 500 }), { params: { id: "order-1" } });

    expect(res.status).toBe(500);
    expect(insertAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "courier.shipment_persist_failed",
        entity_type: "order",
        entity_id: "order-1",
        after: expect.objectContaining({
          courier: "leopards",
          cn_number: "CN999",
          label_url: "https://example.com/label.pdf",
          error: "connection reset",
        }),
      }),
    );
  });

  it("does not release the order-status claim back to 'packed' on a shipment-insert failure", async () => {
    // The claim (order -> 'booked') must stay -- reverting it would let a
    // retry book a second, duplicate shipment against a CN the courier
    // already issued. Confirmed here by never queuing a second update to
    // "orders": if the route tried to release the claim, the shipments
    // insert (the third queued builder) would instead receive the release
    // update's response shape, and the assertion above would fail.
    const orderSelect = builder({ data: packedOrder, error: null });
    const claimUpdate = builder({ data: { ...packedOrder, status: "booked" }, error: null });
    const shipmentInsert = builder({ data: null, error: { message: "connection reset" } });
    const fromMock = vi.fn().mockReturnValueOnce(orderSelect).mockReturnValueOnce(claimUpdate).mockReturnValueOnce(shipmentInsert);
    const supabase = { from: fromMock };
    createClientMock.mockReturnValue(supabase);
    bookCourierShipment.mockResolvedValue({ cnNumber: "CN999", labelUrl: null });

    await POST(req({ weight_grams: 500 }), { params: { id: "order-1" } });

    expect(fromMock).toHaveBeenCalledTimes(3);
  });
});
