import { describe, expect, it, vi, beforeEach } from "vitest";

const requireRoleMock = vi.fn();
vi.mock("@/lib/api-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-auth")>("@/lib/api-auth");
  return { ...actual, requireRole: (...a: unknown[]) => requireRoleMock(...a) };
});

const createClientMock = vi.fn();
const createAdminClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => createClientMock(),
  createAdminClient: () => createAdminClientMock(),
}));

const { GET } = await import("./route");

const authedCheck = {
  ok: true,
  auth: { user: { id: "u1" }, profile: { id: "u1", role: "owner", is_active: true } },
};

/** Thenable + fluent query-builder mock matching Supabase-js's shape. */
function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "is", "order", "limit", "gte", "lt", "lte"]) {
    b[method] = vi.fn(self);
  }
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function req(url: string) {
  return new Request(url);
}

describe("GET /api/accounting/failed-delivery", () => {
  beforeEach(() => {
    requireRoleMock.mockReset();
    createClientMock.mockReset();
  });

  it("propagates requireRole's failure response unchanged", async () => {
    requireRoleMock.mockResolvedValue({ ok: false, response: new Response("denied", { status: 403 }) });
    const res = await GET(req("http://x/api/accounting/failed-delivery"));
    expect(res.status).toBe(403);
  });

  it("applies the from/to window to the order's placement date, matching pl_failed_delivery", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const b = builder({ data: [] });
    createClientMock.mockReturnValue({ from: vi.fn(() => b) });

    const res = await GET(req("http://x/api/accounting/failed-delivery?from=2026-07-01&to=2026-07-31"));
    expect(res.status).toBe(200);
    expect(b.gte).toHaveBeenCalledWith("orders.created_at", "2026-07-01");
    // `to` is inclusive, so the timestamptz bound is the start of the next day.
    expect(b.lt).toHaveBeenCalledWith("orders.created_at", "2026-08-01");
  });

  it("excludes soft-deleted orders", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const b = builder({ data: [] });
    createClientMock.mockReturnValue({ from: vi.fn(() => b) });

    await GET(req("http://x/api/accounting/failed-delivery"));
    expect(b.is).toHaveBeenCalledWith("orders.deleted_at", null);
  });

  it("does not constrain dates when no window is given", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const b = builder({ data: [{ id: "f1" }] });
    createClientMock.mockReturnValue({ from: vi.fn(() => b) });

    const res = await GET(req("http://x/api/accounting/failed-delivery"));
    expect(await res.json()).toEqual({ items: [{ id: "f1" }] });
    expect(b.gte).not.toHaveBeenCalled();
    expect(b.lt).not.toHaveBeenCalled();
  });

  it("rejects a malformed date with 400 VALIDATION_ERROR", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const res = await GET(req("http://x/api/accounting/failed-delivery?from=july"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });

  it("surfaces a DB failure as 500 DB_ERROR", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    createClientMock.mockReturnValue({ from: vi.fn(() => builder({ error: { message: "db down" } })) });

    const res = await GET(req("http://x/api/accounting/failed-delivery"));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.code).toBe("DB_ERROR");
  });
});
