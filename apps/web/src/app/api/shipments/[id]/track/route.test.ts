import { describe, expect, it, vi } from "vitest";

const getClient = vi.fn();
const getCourier = vi.fn();
vi.mock("@/lib/api-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-auth")>("@/lib/api-auth");
  return { ...actual, requireRole: async () => ({ ok: true, auth: { user: { id: "user" } } }) };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: () => getClient(), createAdminClient: () => getClient() }));
vi.mock("@fabble/couriers", async () => {
  const actual = await vi.importActual<typeof import("@fabble/couriers")>("@fabble/couriers");
  return { ...actual, getConnectedLeopardsClient: () => getCourier() };
});

const { POST } = await import("./route");

describe("manual tracking refresh", () => {
  it("preserves the verified status and records an unrecognized raw event", async () => {
    const row = { id: "s1", order_id: "o1", courier: "leopards", cn_number: "CN1", status: "delivered", tracking_history: [] };
    const updates: Record<string, unknown>[] = [];
    const db = { from: vi.fn(() => {
      const q: Record<string, unknown> = {};
      q.select = vi.fn(() => q);
      q.eq = vi.fn(() => q);
      q.update = vi.fn((value: Record<string, unknown>) => { updates.push(value); return q; });
      q.maybeSingle = vi.fn(async () => ({ data: row, error: null }));
      q.then = (resolve: (v: unknown) => void) => resolve({ error: null });
      return q;
    }) };
    getClient.mockReturnValue(db);
    getCourier.mockResolvedValue({ track: async () => [{ status: "in_transit", statusKnown: false, statusRaw: "new code", description: "new code", timestamp: "2026-01-01T00:00:00.000Z" }] });
    const response = await POST(new Request("http://localhost", { method: "POST" }), { params: { id: "s1" } });
    expect(response.status).toBe(422);
    expect(updates[0]).toMatchObject({ status_raw: "new code", tracking_history: [expect.objectContaining({ status: null, statusRaw: "new code" })] });
    expect(updates[0]).not.toHaveProperty("status");
    expect(db.from).toHaveBeenCalledTimes(2);
  });
});
