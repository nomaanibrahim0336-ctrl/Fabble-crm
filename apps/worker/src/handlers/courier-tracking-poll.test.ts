import { describe, expect, it, vi, beforeEach } from "vitest";

const getConnectedLeopardsClient = vi.fn();
const getConnectedPostExClient = vi.fn();
vi.mock("@fabble/couriers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fabble/couriers")>();
  return {
    ...actual,
    getConnectedLeopardsClient: (...a: unknown[]) => getConnectedLeopardsClient(...a),
    getConnectedPostExClient: (...a: unknown[]) => getConnectedPostExClient(...a),
  };
});

const { runCourierTrackingPoll, releaseInventoryForReturnedOrders } = await import("./courier-tracking-poll");

/** A minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "in", "insert", "update", "not"]) b[method] = vi.fn(self);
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
  const rpc = vi.fn(() => Promise.resolve({ data: null, error: null }));
  return { from, rpc } as never;
}

beforeEach(() => {
  getConnectedLeopardsClient.mockReset();
  getConnectedPostExClient.mockReset();
});

describe("runCourierTrackingPoll", () => {
  it("does nothing for a courier that isn't connected, without throwing", async () => {
    getConnectedLeopardsClient.mockResolvedValue(null);
    getConnectedPostExClient.mockResolvedValue(null);
    const supabase = makeSupabase({});

    await expect(runCourierTrackingPoll(supabase)).resolves.toBeUndefined();
    expect((supabase as { from: ReturnType<typeof vi.fn> }).from).not.toHaveBeenCalled();
  });

  it("reconciles Leopards via portal bulk status (getLastStatusByDateRange + status updates)", async () => {
    getConnectedLeopardsClient.mockResolvedValue({
      getLastStatusByDateRange: vi.fn().mockResolvedValue([
        { cnNumber: "CN1", status: "in_transit", statusRaw: "dp", codValue: "0", bookingDate: "", deliveryDate: null },
      ]),
      getShipmentDetailsByOrderId: vi.fn(),
      getActivityLog: vi.fn(),
      track: vi.fn(),
    });
    getConnectedPostExClient.mockResolvedValue(null);

    const shipmentSelect = builder({
      data: [{ id: "ship-1", order_id: "order-1", cn_number: "CN1", status: "booked" }],
      error: null,
    });
    const shipmentUpdate = builder({ data: null, error: null });
    const shipmentUpdate2 = builder({ data: null, error: null });
    const orderSelect = builder({ data: { id: "order-1", status: "booked" }, error: null });
    const orderUpdate = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const supabase = makeSupabase({
      shipments: [shipmentSelect, shipmentUpdate, shipmentUpdate2],
      orders: [orderSelect, orderUpdate],
      order_timeline: [timelineInsert],
    });

    await runCourierTrackingPoll(supabase);

    expect(shipmentUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ status: "in_transit", status_raw: "dp" }));
    expect(orderUpdate.update).toHaveBeenCalledWith({ status: "in_transit" });
    expect(timelineInsert.insert).toHaveBeenCalled();
  });

  it("polls PostEx via portal reconcile (listOrders + status updates)", async () => {
    getConnectedLeopardsClient.mockResolvedValue(null);
    getConnectedPostExClient.mockResolvedValue({
      listOrders: vi.fn().mockResolvedValue([
        {
          trackingNumber: "TN1",
          orderRefNumber: "HUB-1",
          status: "delivered",
          statusRaw: "Delivered",
          deliveryDate: "2026-01-01",
        },
      ]),
      track: vi.fn(),
    });

    const shipmentSelect = builder({
      data: [{ id: "ship-1", order_id: "order-1", cn_number: "TN1", status: "out_for_delivery" }],
      error: null,
    });
    const shipmentUpdate = builder({ data: null, error: null });
    const shipmentUpdate2 = builder({ data: null, error: null });
    const orderSelect = builder({ data: { id: "order-1", status: "out_for_delivery" }, error: null });
    const orderUpdate = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const supabase = makeSupabase({
      shipments: [shipmentSelect, shipmentUpdate, shipmentUpdate2],
      orders: [orderSelect, orderUpdate],
      order_timeline: [timelineInsert],
    });

    await runCourierTrackingPoll(supabase);

    expect(shipmentSelect.eq).toHaveBeenCalledWith("courier", "postex");
    expect(shipmentUpdate.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "delivered", status_raw: "Delivered", delivered_at: "2026-01-01T00:00:00.000Z" }),
    );
    expect(orderUpdate.update).toHaveBeenCalledWith({ status: "delivered" });
    expect(timelineInsert.insert).toHaveBeenCalled();
  });

  it("a failed Leopards bulk-status call doesn't prevent PostEx from being polled", async () => {
    getConnectedLeopardsClient.mockResolvedValue({
      getLastStatusByDateRange: vi.fn().mockRejectedValue(new Error("Leopards API down")),
    });
    getConnectedPostExClient.mockResolvedValue({
      listOrders: vi.fn().mockResolvedValue([]),
      track: vi.fn(),
    });

    const supabase = makeSupabase({});

    await expect(runCourierTrackingPoll(supabase)).resolves.toBeUndefined();
  });

  it("polls both couriers when both are connected", async () => {
    getConnectedLeopardsClient.mockResolvedValue({
      getLastStatusByDateRange: vi.fn().mockResolvedValue([]),
      getShipmentDetailsByOrderId: vi.fn(),
      getActivityLog: vi.fn(),
      track: vi.fn(),
    });
    getConnectedPostExClient.mockResolvedValue({
      listOrders: vi.fn().mockResolvedValue([
        {
          trackingNumber: "TN-ONLY",
          orderRefNumber: "1",
          status: "booked",
          statusRaw: "Booked",
          deliveryDate: null,
        },
      ]),
      track: vi.fn(),
    });

    const postexShipmentSelect = builder({
      data: [{ id: "ship-p2", order_id: "order-2", cn_number: "TN-ONLY", status: "booked" }],
      error: null,
    });
    const shipmentUpdate = builder({ data: null, error: null });
    const shipmentUpdate2 = builder({ data: null, error: null });
    const timelineInsert = builder({ data: null, error: null });
    const supabase = makeSupabase({
      shipments: [postexShipmentSelect, shipmentUpdate, shipmentUpdate2],
      order_timeline: [timelineInsert],
    });

    await runCourierTrackingPoll(supabase);

    expect(postexShipmentSelect.eq).toHaveBeenCalledWith("courier", "postex");
  });
});

describe("releaseInventoryForReturnedOrders", () => {
  it("is a no-op for an empty order list, without querying anything", async () => {
    const supabase = makeSupabase({});
    await expect(releaseInventoryForReturnedOrders(supabase, [])).resolves.toBeUndefined();
  });

  it("releases via ONE atomic RPC per variant, summed across multiple returned orders", async () => {
    const locationSelect = builder({ data: { id: "loc-1" }, error: null });
    const orderItemsSelect = builder({
      data: [
        { variant_id: "var-1", quantity: 2 },
        { variant_id: "var-1", quantity: 1 },
      ],
      error: null,
    });
    const supabase = makeSupabase({
      locations: [locationSelect],
      order_items: [orderItemsSelect],
    });

    await releaseInventoryForReturnedOrders(supabase, ["order-a", "order-b"]);

    // The 3 units across both orders release in a single call. Reading
    // `inventory_levels` directly here would mean the old select-then-update
    // lost-update pattern is back — the queue above has no double for that
    // table, so any such read throws.
    const { rpc } = supabase as unknown as { rpc: ReturnType<typeof vi.fn> };
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("adjust_committed_inventory", {
      p_variant_id: "var-1",
      p_location_id: "loc-1",
      p_delta: -3,
    });
  });
});
