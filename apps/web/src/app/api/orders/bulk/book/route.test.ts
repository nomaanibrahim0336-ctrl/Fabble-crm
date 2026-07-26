import { describe, expect, it, vi, beforeEach } from "vitest";

const requireRoleMock = vi.fn();
vi.mock("@/lib/api-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-auth")>("@/lib/api-auth");
  return { ...actual, requireRole: (...a: unknown[]) => requireRoleMock(...a) };
});

const createClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClientMock() }));

const bookCourierShipment = vi.fn();
const getConnectedLeopardsClient = vi.fn();
vi.mock("@fabble/couriers", async () => {
  const actual = await vi.importActual<typeof import("@fabble/couriers")>("@fabble/couriers");
  return {
    ...actual,
    bookCourierShipment: (...a: unknown[]) => bookCourierShipment(...a),
    getConnectedLeopardsClient: (...a: unknown[]) => getConnectedLeopardsClient(...a),
  };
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
  for (const method of ["select", "eq", "in", "insert", "update"]) b[method] = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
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
  return new Request("http://x/api/orders/bulk/book", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue(authedCheck);
  createClientMock.mockReset();
  bookCourierShipment.mockReset();
  getConnectedLeopardsClient.mockReset();
  insertAuditLog.mockReset().mockResolvedValue(undefined);
  enqueueAutomationTrigger.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/orders/bulk/book — shipment-insert failure (single-order/per-order path)", () => {
  it("persists the courier's real CN to audit_log instead of letting it evaporate into the results array", async () => {
    const ordersSelect = builder({ data: [packedOrder], error: null });
    const claimUpdate = builder({ data: { id: "order-1" }, error: null });
    const shipmentInsert = builder({ data: null, error: { message: "connection reset" } });
    const fromMock = vi.fn().mockReturnValueOnce(ordersSelect).mockReturnValueOnce(claimUpdate).mockReturnValueOnce(shipmentInsert);
    createClientMock.mockReturnValue({ from: fromMock });
    bookCourierShipment.mockResolvedValue({ cnNumber: "CN999", labelUrl: "https://example.com/label.pdf" });

    const res = await POST(req({ order_ids: ["order-1"], weight_grams: 500 }));
    const body = await res.json();

    expect(body.results).toEqual([{ order_id: "order-1", ok: false, error: "connection reset" }]);
    expect(insertAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "courier.shipment_persist_failed",
        entity_type: "order",
        entity_id: "order-1",
        after: expect.objectContaining({ courier: "leopards", cn_number: "CN999", error: "connection reset", source: "bulk" }),
      }),
    );
  });

  it("does not release the claim on a shipment-insert failure (no fourth supabase.from call)", async () => {
    const ordersSelect = builder({ data: [packedOrder], error: null });
    const claimUpdate = builder({ data: { id: "order-1" }, error: null });
    const shipmentInsert = builder({ data: null, error: { message: "connection reset" } });
    const fromMock = vi.fn().mockReturnValueOnce(ordersSelect).mockReturnValueOnce(claimUpdate).mockReturnValueOnce(shipmentInsert);
    createClientMock.mockReturnValue({ from: fromMock });
    bookCourierShipment.mockResolvedValue({ cnNumber: "CN999", labelUrl: null });

    await POST(req({ order_ids: ["order-1"], weight_grams: 500 }));

    expect(fromMock).toHaveBeenCalledTimes(3);
  });
});
