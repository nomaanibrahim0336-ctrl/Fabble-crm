import { describe, expect, it, vi, beforeEach } from "vitest";

const requireRoleMock = vi.fn();
vi.mock("@/lib/api-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-auth")>("@/lib/api-auth");
  return { ...actual, requireRole: (...a: unknown[]) => requireRoleMock(...a) };
});

const createClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClientMock() }));

const enqueueAutomationTrigger = vi.fn();
const enqueueFulfillmentAutomationStart = vi.fn();
vi.mock("@/lib/queue", () => ({
  enqueueAutomationTrigger: (...a: unknown[]) => enqueueAutomationTrigger(...a),
  enqueueFulfillmentAutomationStart: (...a: unknown[]) => enqueueFulfillmentAutomationStart(...a),
}));

const upsertCustomerByIdentity = vi.fn();
vi.mock("@fabble/shared", async () => {
  const actual = await vi.importActual<typeof import("@fabble/shared")>("@fabble/shared");
  return { ...actual, upsertCustomerByIdentity: (...a: unknown[]) => upsertCustomerByIdentity(...a) };
});

const { GET, POST } = await import("./route");

const authedCheck = { ok: true, auth: { user: { id: "u1" }, profile: { id: "u1", role: "owner", is_active: true } } };

/** Thenable + fluent query-builder mock matching Supabase-js's shape. */
function builder(result: { data?: unknown; error?: unknown; count?: number }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "in", "insert", "order", "is", "range", "or", "gte"]) {
    b[method] = vi.fn(self);
  }
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.single = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function req(url: string, init?: RequestInit) {
  return new Request(url, init);
}

describe("GET /api/orders", () => {
  beforeEach(() => {
    requireRoleMock.mockReset();
    createClientMock.mockReset();
  });

  it("propagates requireRole's failure response unchanged (401/403)", async () => {
    const denied = { ok: false, response: new Response("denied", { status: 403 }) };
    requireRoleMock.mockResolvedValue(denied);
    const res = await GET(req("http://x/api/orders"));
    expect(res.status).toBe(403);
  });

  it("rejects an unknown status filter with 400 INVALID_STATUS", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const res = await GET(req("http://x/api/orders?status=not_a_real_status"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATUS");
  });

  it("rejects an unknown channel filter with 400 INVALID_CHANNEL", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const res = await GET(req("http://x/api/orders?channel=carrier_pigeon"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_CHANNEL");
  });

  it("returns a paginated list shape on success", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const listBuilder = builder({ data: [{ id: "o1" }], count: 1 });
    createClientMock.mockReturnValue({ from: vi.fn(() => listBuilder) });

    const res = await GET(req("http://x/api/orders?page=2&pageSize=10"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ orders: [{ id: "o1" }], total: 1, page: 2, pageSize: 10 });
  });

  it("clamps pageSize to MAX_PAGE_SIZE (100)", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const listBuilder = builder({ data: [], count: 0 });
    createClientMock.mockReturnValue({ from: vi.fn(() => listBuilder) });

    const res = await GET(req("http://x/api/orders?pageSize=99999"));
    const body = await res.json();
    expect(body.pageSize).toBe(100);
  });
});

describe("POST /api/orders", () => {
  beforeEach(() => {
    requireRoleMock.mockReset();
    createClientMock.mockReset();
    enqueueAutomationTrigger.mockReset();
    enqueueFulfillmentAutomationStart.mockReset();
    upsertCustomerByIdentity.mockReset();
  });

  async function post(body: unknown) {
    requireRoleMock.mockResolvedValue(authedCheck);
    return POST(req("http://x/api/orders", { method: "POST", body: JSON.stringify(body) }));
  }

  it("rejects a non-JSON body with 400 INVALID_BODY", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const res = await POST(req("http://x/api/orders", { method: "POST", body: "not json" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_BODY");
  });

  it("requires 'phone'", async () => {
    const res = await post({ channel: "manual", items: [] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/'phone' is required/);
  });

  it("rejects an unparseable phone number with 400 INVALID_PHONE", async () => {
    const res = await post({ phone: "not-a-phone", channel: "manual", items: [] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_PHONE");
  });

  it("rejects a channel outside MANUAL_ORDER_CHANNELS (e.g. 'shopify' isn't manually loggable)", async () => {
    const res = await post({ phone: "03001234567", channel: "shopify", items: [] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/'channel' must be one of/);
  });

  it("rejects an empty items array", async () => {
    const res = await post({ phone: "03001234567", channel: "manual", items: [] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/non-empty array/);
  });

  it("rejects an item missing variant_id/quantity", async () => {
    const res = await post({ phone: "03001234567", channel: "manual", items: [{ variant_id: "v1" }] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/positive integer 'quantity'/);
  });

  it("rejects a reference to an unknown variant_id", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const variantsBuilder = builder({ data: [] }); // no matching variants returned
    createClientMock.mockReturnValue({ from: vi.fn(() => variantsBuilder) });

    const res = await post({
      phone: "03001234567",
      channel: "manual",
      items: [{ variant_id: "ghost", quantity: 1 }],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/Unknown variant: ghost/);
  });

  it("returns 409 BLOCKED_CUSTOMER for a blocked-risk customer unless override_blocked is set", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const variantsBuilder = builder({ data: [{ id: "v1", sku: "SKU1", price: 100, products: { title: "Shirt" } }] });
    const customerBuilder = builder({ data: { id: "c1", full_name: "Jane", cod_risk_score: "blocked" } });
    const fromMock = vi.fn().mockReturnValueOnce(variantsBuilder).mockReturnValueOnce(customerBuilder);
    createClientMock.mockReturnValue({ from: fromMock });
    upsertCustomerByIdentity.mockResolvedValue("c1");

    const res = await post({
      phone: "03001234567",
      channel: "manual",
      items: [{ variant_id: "v1", quantity: 1 }],
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("BLOCKED_CUSTOMER");
    expect(body.error.message).toContain("Jane");
  });

  it("creates the order on a well-formed, non-blocked request (full happy path)", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const variantsBuilder = builder({ data: [{ id: "v1", sku: "SKU1", price: 250, option1: null, option2: null, products: { title: "Shirt" } }] });
    const customerBuilder = builder({ data: { id: "c1", full_name: "Jane", cod_risk_score: "low" } });
    const orderBuilder = builder({ data: { id: "order-1", order_number: "HUB-1001" } });
    const itemsBuilder = builder({ data: null, error: null });
    const timelineBuilder = builder({ data: null, error: null });
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(variantsBuilder)
      .mockReturnValueOnce(customerBuilder)
      .mockReturnValueOnce(orderBuilder)
      .mockReturnValueOnce(itemsBuilder)
      .mockReturnValueOnce(timelineBuilder);
    const rpcMock = vi.fn().mockResolvedValue({ data: "HUB-1001", error: null });
    createClientMock.mockReturnValue({ from: fromMock, rpc: rpcMock });
    upsertCustomerByIdentity.mockResolvedValue("c1");

    const res = await post({
      phone: "03001234567",
      full_name: "Jane",
      channel: "manual",
      payment_method: "cod",
      shipping_fee: 200,
      discount: 0,
      items: [{ variant_id: "v1", quantity: 2 }],
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.order).toEqual({ id: "order-1", order_number: "HUB-1001" });
    expect(orderBuilder.insert).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal: 500, shipping_fee: 200, discount: 0, total: 700, status: "new" }),
    );
    expect(enqueueAutomationTrigger).toHaveBeenCalledWith({ trigger: "order.created", entityId: "order-1" });
  });
});
