import { describe, expect, it, vi } from "vitest";

import { adjustCommittedInventory, releaseInventoryOnReturn } from "./inventory";

/** Thenable + fluent query-builder mock matching Supabase-js's shape. */
function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq"]) b[method] = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function makeAdmin(opts: {
  location?: { data?: unknown; error?: unknown };
  items?: { data?: unknown; error?: unknown };
  rpcError?: { message: string } | null;
}) {
  const rpc = vi.fn(() => Promise.resolve({ data: null, error: opts.rpcError ?? null }));
  const from = vi.fn((table: string) => {
    if (table === "locations") return builder(opts.location ?? { data: { id: "loc-1" }, error: null });
    if (table === "order_items") return builder(opts.items ?? { data: [], error: null });
    throw new Error(`unexpected supabase.from("${table}")`);
  });
  return { admin: { from, rpc } as never, rpc, from };
}

describe("adjustCommittedInventory", () => {
  it("routes every delta through the atomic RPC, never a select-then-update", async () => {
    const { admin, rpc, from } = makeAdmin({});

    await adjustCommittedInventory(admin, [{ variantId: "var-1", delta: 3 }]);

    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", {
      p_variant_id: "var-1",
      p_location_id: "loc-1",
      p_delta: 3,
    });
    // Only the location lookup should touch a table directly — any read of
    // `inventory_levels` here would mean the lost-update pattern is back.
    expect(from).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith("locations");
  });

  it("sums a repeated variant into ONE atomic call rather than several", async () => {
    // Two line items of the same variant on one order previously produced
    // two read-modify-write pairs, doubling the race window and briefly
    // exposing a half-applied value to concurrent readers.
    const { admin, rpc } = makeAdmin({});

    await adjustCommittedInventory(admin, [
      { variantId: "var-1", delta: 2 },
      { variantId: "var-1", delta: 3 },
      { variantId: "var-2", delta: 1 },
    ]);

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", expect.objectContaining({ p_variant_id: "var-1", p_delta: 5 }));
    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", expect.objectContaining({ p_variant_id: "var-2", p_delta: 1 }));
  });

  it("passes a release through as a negative delta (the DB floors at 0, not the caller)", async () => {
    const { admin, rpc } = makeAdmin({});

    await adjustCommittedInventory(admin, [{ variantId: "var-1", delta: -4 }]);

    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", expect.objectContaining({ p_delta: -4 }));
  });

  it("skips deltas that net to zero without calling the RPC", async () => {
    const { admin, rpc } = makeAdmin({});

    await adjustCommittedInventory(admin, [
      { variantId: "var-1", delta: 2 },
      { variantId: "var-1", delta: -2 },
    ]);

    expect(rpc).not.toHaveBeenCalled();
  });

  it("is a no-op when every delta is zero, without even resolving the location", async () => {
    const { admin, from, rpc } = makeAdmin({});

    const result = await adjustCommittedInventory(admin, [{ variantId: "var-1", delta: 0 }]);

    expect(result).toEqual({ error: null });
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("surfaces an RPC failure to the caller rather than silently continuing", async () => {
    const { admin } = makeAdmin({ rpcError: { message: "deadlock detected" } });

    const result = await adjustCommittedInventory(admin, [{ variantId: "var-1", delta: 1 }]);

    expect(result).toEqual({ error: "deadlock detected" });
  });

  it("no-ops when no default location is configured", async () => {
    const { admin, rpc } = makeAdmin({ location: { data: null, error: null } });

    const result = await adjustCommittedInventory(admin, [{ variantId: "var-1", delta: 1 }]);

    expect(result).toEqual({ error: null });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("releaseInventoryOnReturn", () => {
  it("releases each line item's quantity as a negative delta", async () => {
    const { admin, rpc } = makeAdmin({
      items: {
        data: [
          { variant_id: "var-1", quantity: 2 },
          { variant_id: "var-2", quantity: 1 },
        ],
        error: null,
      },
    });

    await releaseInventoryOnReturn(admin, "order-1");

    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", expect.objectContaining({ p_variant_id: "var-1", p_delta: -2 }));
    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", expect.objectContaining({ p_variant_id: "var-2", p_delta: -1 }));
  });

  it("ignores line items with no variant (a deleted or unmapped product)", async () => {
    const { admin, rpc } = makeAdmin({
      items: { data: [{ variant_id: null, quantity: 5 }], error: null },
    });

    await releaseInventoryOnReturn(admin, "order-1");

    expect(rpc).not.toHaveBeenCalled();
  });
});
