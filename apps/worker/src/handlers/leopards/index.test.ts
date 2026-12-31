import { describe, expect, it, vi } from "vitest";

const { dispatchLeopardsTopic } = await import("./index");

/** A minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  b.select = vi.fn(self);
  b.eq = vi.fn(self);
  b.in = vi.fn(self);
  b.insert = vi.fn(self);
  b.update = vi.fn(self);
  b.order = vi.fn(self);
  b.limit = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

/** Queues one mock builder per `.from(table)` call, in call order, per table. */
function makeSupabase(queues: Record<string, ReturnType<typeof builder>[]>) {
  const from = vi.fn((table: string) => {
    const queue = queues[table];
    if (!queue || queue.length === 0) {
      throw new Error(`unexpected supabase.from("${table}") call — no more test doubles queued`);
    }
    return queue.shift()!;
  });
  const rpc = vi.fn(() => Promise.resolve({ data: null, error: null }));
  return { from, rpc } as never;
}

const shipmentRow = (overrides: Partial<{ id: string; order_id: string; status: string }> = {}) => ({
  id: "ship-1",
  order_id: "order-1",
  status: "booked",
  ...overrides,
});

const orderRow = (overrides: Partial<{ id: string; status: string }> = {}) => ({
  id: "order-1",
  status: "booked",
  ...overrides,
});

describe("dispatchLeopardsTopic", () => {
  it("marks processed without throwing when the payload fails schema validation", async () => {
    const supabase = makeSupabase({});
    await expect(dispatchLeopardsTopic("status_push", { data: [] }, supabase)).resolves.toBeUndefined();
    await expect(dispatchLeopardsTopic("status_push", { not: "the right shape" }, supabase)).resolves.toBeUndefined();
    expect((supabase as { from: ReturnType<typeof vi.fn> }).from).not.toHaveBeenCalled();
  });

  it("updates the shipment and advances the order on a valid transition", async () => {
    const shipmentSelect = builder({ data: shipmentRow({ status: "booked" }), error: null });
    const shipmentUpdate = builder({ data: null, error: null });
    const orderSelect = builder({ data: orderRow({ status: "booked" }), error: null });
    const orderUpdate = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const supabase = makeSupabase({
      shipments: [shipmentSelect, shipmentUpdate],
      orders: [orderSelect, orderUpdate],
      order_timeline: [timelineInsert],
    });

    // "dp" = Leopards Push status code for "departed from origin city" -> in_transit.
    await dispatchLeopardsTopic(
      "status_push",
      { data: [{ cn_number: "CN123", status: "dp" }] },
      supabase,
    );

    expect(shipmentUpdate.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "in_transit", status_raw: "dp" }),
    );
    expect(orderUpdate.update).toHaveBeenCalledWith({ status: "in_transit" });
    expect(timelineInsert.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        order_id: "order-1",
        event: "shipment_status_changed",
        detail: expect.objectContaining({ courier: "leopards", cn_number: "CN123", status: "in_transit" }),
        actor: "system:leopards-push",
      }),
    );
  });

  it("never overwrites a shipment already in a terminal state", async () => {
    const shipmentSelect = builder({ data: shipmentRow({ status: "delivered" }), error: null });
    const supabase = makeSupabase({ shipments: [shipmentSelect] });

    // A late/duplicate push claiming the parcel is still in transit must not
    // regress an already-delivered shipment. Any further supabase.from call
    // (an update, an order lookup, a timeline insert) throws because nothing
    // else is queued -- so this also asserts no such calls happen.
    await dispatchLeopardsTopic("status_push", { data: [{ cn_number: "CN123", status: "dp" }] }, supabase);

    expect(shipmentSelect.select).toHaveBeenCalled();
  });

  it("no-ops when the pushed status matches the shipment's current status", async () => {
    const shipmentSelect = builder({ data: { ...shipmentRow({ status: "in_transit" }), status_raw: "dp" }, error: null });
    const supabase = makeSupabase({ shipments: [shipmentSelect] });

    await dispatchLeopardsTopic("status_push", { data: [{ cn_number: "CN123", status: "dp" }] }, supabase);

    expect(shipmentSelect.select).toHaveBeenCalled();
  });

  it("records a new journey event even when both codes mean in transit", async () => {
    const shipmentSelect = builder({ data: { ...shipmentRow({ status: "in_transit" }), status_raw: "dp", tracking_history: [] }, error: null });
    const shipmentUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({ shipments: [shipmentSelect, shipmentUpdate] });
    await dispatchLeopardsTopic("status_push", { data: [{ cn_number: "CN123", status: "ar" }] }, supabase);
    expect(shipmentUpdate.update).toHaveBeenCalledWith(expect.objectContaining({
      status_raw: "ar", tracking_history: [expect.objectContaining({ status: "in_transit", statusRaw: "ar" })],
    }));
    expect((shipmentUpdate.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).not.toHaveProperty("status");
  });

  it("records a new reason for the same courier status code", async () => {
    const shipmentSelect = builder({ data: { ...shipmentRow({ status: "failed_attempt" }), status_raw: "pn1", tracking_history: [
      { status: "failed_attempt", statusRaw: "pn1", description: "First reason", timestamp: "2026-01-01T00:00:00Z" },
    ] }, error: null });
    const shipmentUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({ shipments: [shipmentSelect, shipmentUpdate] });
    await dispatchLeopardsTopic("status_push", { data: [{ cn_number: "CN123", status: "pn1", reason: "Updated reason" }] }, supabase);
    expect(shipmentUpdate.update).toHaveBeenCalledWith(expect.objectContaining({
      tracking_history: expect.arrayContaining([expect.objectContaining({ description: "Updated reason" })]),
    }));
  });

  it("does not replace a verified shipment status with an unknown code", async () => {
    const shipmentSelect = builder({ data: { ...shipmentRow({ status: "delivered" }), status_raw: "dv", tracking_history: [] }, error: null });
    const shipmentUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({ shipments: [shipmentSelect, shipmentUpdate] });
    await dispatchLeopardsTopic("status_push", { data: [{ cn_number: "CN123", status: "new-code" }] }, supabase);
    expect(shipmentUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ status_raw: "new-code" }));
    expect((shipmentUpdate.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).not.toHaveProperty("status");
  });

  it("ignores a push for an unknown cn_number instead of throwing", async () => {
    // Handler looks up the shipment, then (on miss) tries getConnectedLeopardsClient
    // via integrations, then re-looks up the shipment. With no connected client and
    // still-missing CN, it must continue without throwing.
    const shipmentSelectMiss = builder({ data: null, error: null });
    const integrationsSelect = builder({ data: null, error: null });
    const shipmentSelectMissAgain = builder({ data: null, error: null });
    const supabase = makeSupabase({
      shipments: [shipmentSelectMiss, shipmentSelectMissAgain],
      integrations: [integrationsSelect],
    });

    await expect(
      dispatchLeopardsTopic("status_push", { data: [{ cn_number: "UNKNOWN", status: "dp" }] }, supabase),
    ).resolves.toBeUndefined();

    expect(shipmentSelectMiss.select).toHaveBeenCalled();
    expect(integrationsSelect.select).toHaveBeenCalled();
    expect(shipmentSelectMissAgain.select).toHaveBeenCalled();
  });

  it("releases the committed-inventory hold once a return completes", async () => {
    const shipmentSelect = builder({ data: shipmentRow({ status: "returning" }), error: null });
    const shipmentUpdate = builder({ data: null, error: null });
    const orderSelect = builder({ data: orderRow({ status: "returning" }), error: null });
    const orderUpdate = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const locationSelect = builder({ data: { id: "loc-1" }, error: null });
    const orderItemsSelect = builder({ data: [{ variant_id: "var-1", quantity: 2 }], error: null });
    const supabase = makeSupabase({
      shipments: [shipmentSelect, shipmentUpdate],
      orders: [orderSelect, orderUpdate],
      order_timeline: [timelineInsert],
      locations: [locationSelect],
      order_items: [orderItemsSelect],
    });

    // "rw" = Leopards Push status code for a completed return -> returned.
    await dispatchLeopardsTopic("status_push", { data: [{ cn_number: "CN123", status: "rw" }] }, supabase);

    expect(orderUpdate.update).toHaveBeenCalledWith({ status: "returned" });
    // Released atomically. This push races the 3-hourly tracking poll, which
    // can mark the same order returned concurrently — with the old
    // select-then-update the two could double-release the hold. No
    // `inventory_levels` double is queued, so a direct read would throw.
    const { rpc } = supabase as unknown as { rpc: ReturnType<typeof vi.fn> };
    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", {
      p_variant_id: "var-1",
      p_location_id: "loc-1",
      p_delta: -2,
    });
  });

  it("batches the inventory release across every returned order in one push, not once per item", async () => {
    const shipmentSelectA = builder({ data: shipmentRow({ id: "ship-a", order_id: "order-a", status: "returning" }), error: null });
    const shipmentUpdateA = builder({ data: null, error: null });
    const orderSelectA = builder({ data: orderRow({ id: "order-a", status: "returning" }), error: null });
    const orderUpdateA = builder({ data: null, error: null });
    const shipmentSelectB = builder({ data: shipmentRow({ id: "ship-b", order_id: "order-b", status: "returning" }), error: null });
    const shipmentUpdateB = builder({ data: null, error: null });
    const orderSelectB = builder({ data: orderRow({ id: "order-b", status: "returning" }), error: null });
    const orderUpdateB = builder({ data: null, error: null });
    const timelineInsertA = builder({ data: null, error: null });
    const timelineInsertB = builder({ data: null, error: null });
    const locationSelect = builder({ data: { id: "loc-1" }, error: null });
    const orderItemsSelect = builder({ data: [], error: null });
    const supabase = makeSupabase({
      shipments: [shipmentSelectA, shipmentUpdateA, shipmentSelectB, shipmentUpdateB],
      orders: [orderSelectA, orderUpdateA, orderSelectB, orderUpdateB],
      order_timeline: [timelineInsertA, timelineInsertB],
      // Exactly one queued response per table -- a second call to
      // "locations" or "order_items" would throw, proving the release ran
      // once for both orders rather than once per item.
      locations: [locationSelect],
      order_items: [orderItemsSelect],
    });

    await dispatchLeopardsTopic(
      "status_push",
      {
        data: [
          { cn_number: "CN-A", status: "rw" },
          { cn_number: "CN-B", status: "rw" },
        ],
      },
      supabase,
    );

    expect(orderUpdateA.update).toHaveBeenCalledWith({ status: "returned" });
    expect(orderUpdateB.update).toHaveBeenCalledWith({ status: "returned" });
  });
});
