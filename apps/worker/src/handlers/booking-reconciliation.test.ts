import { describe, expect, it, vi } from "vitest";

const { runBookingReconciliation } = await import("./booking-reconciliation");

/** A minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "in", "lt", "order", "limit", "insert"]) b[method] = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function makeSupabase(queues: Record<string, ReturnType<typeof builder>[]>) {
  const from = vi.fn((table: string) => {
    const queue = queues[table];
    if (!queue || queue.length === 0) {
      throw new Error(`unexpected supabase.from("${table}") call — no more test doubles queued`);
    }
    return queue.shift()!;
  });
  return { from } as never;
}

const oldOrder = (overrides: Partial<{ id: string; order_number: string; updated_at: string }> = {}) => ({
  id: "order-1",
  order_number: "HUB-1001",
  updated_at: "2020-01-01T00:00:00.000Z",
  ...overrides,
});

describe("runBookingReconciliation", () => {
  it("is a no-op when there are no booked orders past the grace period", async () => {
    const bookedSelect = builder({ data: [], error: null });
    const supabase = makeSupabase({ orders: [bookedSelect] });

    await expect(runBookingReconciliation(supabase)).resolves.toBeUndefined();
  });

  it("does nothing for a booked order that already has a shipments row", async () => {
    const bookedSelect = builder({ data: [oldOrder()], error: null });
    const shipmentsSelect = builder({ data: [{ order_id: "order-1" }], error: null });
    const supabase = makeSupabase({ orders: [bookedSelect], shipments: [shipmentsSelect] });

    await runBookingReconciliation(supabase);
    // No further supabase.from calls queued for order_timeline/audit_log --
    // if the code incorrectly treated this as an orphan, the next call
    // would throw for lack of a queued test double.
  });

  it("self-heals an orphan using the durable courier.shipment_persist_failed audit record", async () => {
    const bookedSelect = builder({ data: [oldOrder()], error: null });
    const shipmentsSelect = builder({ data: [], error: null });
    const auditSelect = builder({
      data: {
        after: {
          courier: "leopards",
          cn_number: "CN999",
          label_url: "https://example.com/label.pdf",
          cod_amount: 1500,
          weight_grams: 500,
          pieces: 1,
        },
      },
      error: null,
    });
    const shipmentInsert = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const supabase = makeSupabase({
      orders: [bookedSelect],
      shipments: [shipmentsSelect, shipmentInsert],
      audit_log: [auditSelect],
      order_timeline: [timelineInsert],
    });

    await runBookingReconciliation(supabase);

    expect(shipmentInsert.insert).toHaveBeenCalledWith(
      expect.objectContaining({ order_id: "order-1", courier: "leopards", cn_number: "CN999", status: "booked" }),
    );
    expect(timelineInsert.insert).toHaveBeenCalledWith(
      expect.objectContaining({ order_id: "order-1", event: "booking_reconciliation_recovered" }),
    );
  });

  it("flags (not auto-recovers) an orphan with no durable audit record", async () => {
    const bookedSelect = builder({ data: [oldOrder()], error: null });
    const shipmentsSelect = builder({ data: [], error: null });
    const auditSelect = builder({ data: null, error: null });
    const alreadyFlaggedSelect = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const supabase = makeSupabase({
      orders: [bookedSelect],
      shipments: [shipmentsSelect],
      audit_log: [auditSelect],
      order_timeline: [alreadyFlaggedSelect, timelineInsert],
    });

    await runBookingReconciliation(supabase);

    expect(timelineInsert.insert).toHaveBeenCalledWith(
      expect.objectContaining({ order_id: "order-1", event: "booking_reconciliation_orphan_detected" }),
    );
  });

  it("only flags an unresolved orphan once, not on every sweep", async () => {
    const bookedSelect = builder({ data: [oldOrder()], error: null });
    const shipmentsSelect = builder({ data: [], error: null });
    const auditSelect = builder({ data: null, error: null });
    const alreadyFlaggedSelect = builder({ data: { id: "existing-timeline-row" }, error: null });
    const supabase = makeSupabase({
      orders: [bookedSelect],
      shipments: [shipmentsSelect],
      audit_log: [auditSelect],
      order_timeline: [alreadyFlaggedSelect],
    });

    // No timeline insert is queued -- if the code inserted a duplicate flag
    // anyway, the next supabase.from("order_timeline") call would throw.
    await expect(runBookingReconciliation(supabase)).resolves.toBeUndefined();
  });

  it("does not treat cn_number without a courier (or vice versa) as a usable rescue record", async () => {
    const bookedSelect = builder({ data: [oldOrder()], error: null });
    const shipmentsSelect = builder({ data: [], error: null });
    const auditSelect = builder({ data: { after: { cn_number: "CN999" } }, error: null }); // no `courier`
    const alreadyFlaggedSelect = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const supabase = makeSupabase({
      orders: [bookedSelect],
      shipments: [shipmentsSelect],
      audit_log: [auditSelect],
      order_timeline: [alreadyFlaggedSelect, timelineInsert],
    });

    await runBookingReconciliation(supabase);

    expect(timelineInsert.insert).toHaveBeenCalledWith(
      expect.objectContaining({ event: "booking_reconciliation_orphan_detected" }),
    );
  });
});
