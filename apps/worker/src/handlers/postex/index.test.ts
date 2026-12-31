import { describe, expect, it, vi } from "vitest";
import { dispatchPostExTopic } from "./index";

function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  for (const method of ["select", "eq", "update", "insert"]) b[method] = vi.fn(() => b);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (value: unknown) => void) => resolve(result);
  return b;
}

describe("PostEx status push", () => {
  it("keeps the existing status and records an unknown message for review", async () => {
    const lookup = builder({ data: { id: "s", order_id: "o", status: "delivered", status_raw: "Delivered", tracking_history: [] }, error: null });
    const update = builder({ data: null, error: null });
    const queues = [lookup, update];
    const db = { from: vi.fn(() => queues.shift()) } as never;
    await dispatchPostExTopic("status_push", { trackingNumber: "CN1", transactionStatusMessage: "Unrecognized message" }, db);
    expect(update.update).toHaveBeenCalledWith(expect.objectContaining({ status_raw: "Unrecognized message" }));
    expect((update.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).not.toHaveProperty("status");
  });

  it("uses the documented event message vocabulary without a message code", async () => {
    const lookup = builder({ data: { id: "s", order_id: "o", status: "booked", status_raw: "Booked", tracking_history: [] }, error: null });
    const update = builder({ data: null, error: null });
    const queues = [lookup, update];
    const db = { from: vi.fn(() => queues.shift()) } as never;
    await dispatchPostExTopic("status_push", { trackingNumber: "CN1", transactionStatusMessage: "At Merchant's Warehouse" }, db);
    expect(update.update).toHaveBeenCalledWith(expect.objectContaining({ status_raw: "At Merchant's Warehouse" }));
    expect((update.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).not.toHaveProperty("status");
  });
});
