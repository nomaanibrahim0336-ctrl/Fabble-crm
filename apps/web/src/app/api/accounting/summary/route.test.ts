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

/** Stubs every `pl_*` RPC the route fans out to. Table-returning ones yield rows. */
const TABLE_RETURNING = new Set(["pl_net_revenue", "pl_marketing", "pl_fixed_overheads"]);

function rpcClient(overrides: Record<string, unknown> = {}) {
  const rpc = vi.fn((name: string) =>
    Promise.resolve({
      data: name in overrides ? overrides[name] : TABLE_RETURNING.has(name) ? [] : 0,
      error: null,
    }),
  );
  return { client: { rpc }, rpc };
}

function req(from = "2026-07-01", to = "2026-07-31") {
  return new Request(`http://x/api/accounting/summary?from=${from}&to=${to}`);
}

describe("GET /api/accounting/summary", () => {
  beforeEach(() => {
    requireRoleMock.mockReset();
    createClientMock.mockReset();
    createAdminClientMock.mockReset();
  });

  it("propagates requireRole's failure response unchanged", async () => {
    requireRoleMock.mockResolvedValue({ ok: false, response: new Response("denied", { status: 403 }) });
    const res = await GET(req());
    expect(res.status).toBe(403);
  });

  it("requires both from and to", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const res = await GET(new Request("http://x/api/accounting/summary?from=2026-07-01"));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
  });

  it("reaches the pl_* RPCs with the service-role client, never the session client", async () => {
    // EXECUTE on the pl_* functions is revoked from anon/authenticated, so the
    // session client would 401 against every one of them.
    requireRoleMock.mockResolvedValue(authedCheck);
    const { client } = rpcClient();
    createAdminClientMock.mockReturnValue(client);

    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(createAdminClientMock).toHaveBeenCalled();
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it("computes the 6-step P&L from the RPC results", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    const { client } = rpcClient({
      pl_net_revenue: [{ gross_sales: 1000, total_discounts: 100, total_refunds: 50, net_revenue: 850 }],
      pl_cogs: 300,
      pl_marketing: [{ channel: "meta", total: 100 }],
      pl_outbound_logistics: 50,
      pl_pps_fees: 10,
      pl_failed_delivery: 20,
      pl_commissions: 30,
      pl_fixed_overheads: [{ category: "rent", total: 40 }],
      pl_tax_expense: 25,
      pl_order_count: 5,
    });
    createAdminClientMock.mockReturnValue(client);

    const { summary } = await (await GET(req())).json();

    expect(summary.net_revenue).toBe(850);
    expect(summary.gross_profit).toBe(550); // 850 - 300
    expect(summary.total_operating_expenses).toBe(250); // 100+50+10+20+30+40
    expect(summary.operating_profit).toBe(300); // 550 - 250
    expect(summary.net_profit).toBe(275); // 300 - 25
    expect(summary.average_order_value).toBe(170); // 850 / 5
  });

  it("surfaces an RPC failure as 500 DB_ERROR", async () => {
    requireRoleMock.mockResolvedValue(authedCheck);
    createAdminClientMock.mockReturnValue({
      rpc: vi.fn((name: string) =>
        Promise.resolve(
          name === "pl_cogs" ? { data: null, error: { message: "boom" } } : { data: 0, error: null },
        ),
      ),
    });

    const res = await GET(req());
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("DB_ERROR");
  });
});
