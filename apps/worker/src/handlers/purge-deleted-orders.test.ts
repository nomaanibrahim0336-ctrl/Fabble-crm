import { describe, expect, it, vi } from "vitest";

const { runPurgeDeletedOrders } = await import("./purge-deleted-orders");

/** A minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  b.select = vi.fn(self);
  b.not = vi.fn(self);
  b.lt = vi.fn(self);
  b.limit = vi.fn(self);
  b.returns = vi.fn(self);
  b.delete = vi.fn(self);
  b.in = vi.fn(self);
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function makeSupabase(opts: {
  candidates?: { id: string }[];
  candidatesError?: unknown;
  shipmentsError?: unknown;
  ordersDeleteError?: unknown;
}) {
  const selectBuilder = builder({ data: opts.candidates ?? [], error: opts.candidatesError ?? null });
  const shipmentsDeleteBuilder = builder({ data: null, error: opts.shipmentsError ?? null });
  const ordersDeleteBuilder = builder({ data: null, error: opts.ordersDeleteError ?? null });

  let ordersFromCalls = 0;
  const from = vi.fn((table: string) => {
    if (table === "orders") {
      ordersFromCalls += 1;
      return ordersFromCalls === 1 ? selectBuilder : ordersDeleteBuilder;
    }
    if (table === "shipments") return shipmentsDeleteBuilder;
    throw new Error(`unexpected supabase.from("${table}")`);
  });
  return { client: { from } as never, selectBuilder, shipmentsDeleteBuilder, ordersDeleteBuilder };
}

describe("runPurgeDeletedOrders", () => {
  it("is a no-op when nothing is eligible for purge", async () => {
    const { client, shipmentsDeleteBuilder } = makeSupabase({ candidates: [] });

    await runPurgeDeletedOrders(client);

    expect((shipmentsDeleteBuilder as { delete: ReturnType<typeof vi.fn> }).delete).not.toHaveBeenCalled();
  });

  it("only selects orders soft-deleted longer than the retention window", async () => {
    const { client, selectBuilder } = makeSupabase({ candidates: [] });

    await runPurgeDeletedOrders(client);

    const b = selectBuilder as Record<string, ReturnType<typeof vi.fn>>;
    expect(b.not).toHaveBeenCalledWith("deleted_at", "is", null);
    expect(b.lt).toHaveBeenCalledWith("deleted_at", expect.any(String));
  });

  it("deletes shipments before deleting the orders themselves, both scoped to the eligible ids", async () => {
    const { client, shipmentsDeleteBuilder, ordersDeleteBuilder } = makeSupabase({
      candidates: [{ id: "order-1" }, { id: "order-2" }],
    });

    await runPurgeDeletedOrders(client);

    expect((shipmentsDeleteBuilder as { in: ReturnType<typeof vi.fn> }).in).toHaveBeenCalledWith("order_id", [
      "order-1",
      "order-2",
    ]);
    expect((ordersDeleteBuilder as { in: ReturnType<typeof vi.fn> }).in).toHaveBeenCalledWith("id", [
      "order-1",
      "order-2",
    ]);
  });

  it("throws (so the job retries) if deleting shipments fails, without deleting the orders", async () => {
    const { client, ordersDeleteBuilder } = makeSupabase({
      candidates: [{ id: "order-1" }],
      shipmentsError: { message: "db down" },
    });

    await expect(runPurgeDeletedOrders(client)).rejects.toThrow("db down");
    expect((ordersDeleteBuilder as { in: ReturnType<typeof vi.fn> }).in).not.toHaveBeenCalled();
  });

  it("throws if deleting the orders themselves fails", async () => {
    const { client } = makeSupabase({
      candidates: [{ id: "order-1" }],
      ordersDeleteError: { message: "constraint violation" },
    });

    await expect(runPurgeDeletedOrders(client)).rejects.toThrow("constraint violation");
  });
});
