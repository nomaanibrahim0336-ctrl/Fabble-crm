import { describe, expect, it, vi } from "vitest";
import type { FulfillmentAutomationSettings } from "@fabble/shared";

const { runFulfillmentAutomationSweep } = await import("./sweep");

/** Minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "in", "order", "limit", "insert", "update", "returns"]) b[method] = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.single = vi.fn(() => Promise.resolve(result));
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

function makeSettings(overrides: Partial<FulfillmentAutomationSettings> = {}): FulfillmentAutomationSettings {
  return {
    id: true,
    enabled: true,
    stage_verification_enabled: true,
    stage_packing_enabled: true,
    stage_courier_booking_enabled: true,
    stage_dispatch_enabled: true,
    stage_delivery_tracking_enabled: true,
    stage_failed_delivery_enabled: true,
    reminders_enabled: true,
    default_courier: "leopards",
    default_weight_grams: 500,
    default_pieces: 1,
    template_verification: "order_verification",
    template_verification_reconsideration: "order_verification_reconsideration",
    template_packing_auth: "packing_authorization",
    template_packing_reconsideration: "packing_reconsideration",
    template_dispatch: "dispatch_notice",
    template_out_for_delivery: "out_for_delivery",
    template_delivered: "delivered",
    template_failed_delivery: "failed_delivery",
    template_failed_delivery_reconsideration: "failed_delivery_reconsideration",
    template_not_interested: null,
    updated_at: new Date(0).toISOString(),
    updated_by: null,
    ...overrides,
  };
}

function makeQueue() {
  const add = vi.fn().mockResolvedValue(undefined);
  return { add } as never;
}

const now = new Date().toISOString();

describe("runFulfillmentAutomationSweep", () => {
  it("does nothing when the sweep query returns no active rows", async () => {
    const supabase = makeSupabase({
      fulfillment_automation_settings: [builder({ data: makeSettings(), error: null })],
      order_fulfillment_state: [builder({ data: [], error: null })],
    });
    await expect(runFulfillmentAutomationSweep(supabase, makeQueue())).resolves.toBeUndefined();
  });

  it("resumes a frozen awaiting_reply row by RESTORING the wait (not re-entering the stage) so the customer is never re-asked", async () => {
    // Regression pin: the previous sweep called enterStage() on every frozen
    // row. For a row that had already sent its verification ask before being
    // frozen by a toggle flip, enterStage() re-sent the same template every
    // time an ops user turned the toggle off/on — so the customer would
    // receive the same ask repeatedly.
    const frozenRow = {
      id: "state-1",
      order_id: "order-1",
      customer_id: "customer-1",
      stage: "verification",
      stage_status: "frozen",
      frozen_from_status: "awaiting_reply",
      awaiting_since: now,
      reminder_24h_sent_at: null,
      reminder_48h_sent_at: null,
      reconsideration_sent_at: null,
      last_inbound_payload: null,
      last_shipment_status: null,
      created_at: now,
      updated_at: now,
    };
    const resumeUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({
      fulfillment_automation_settings: [builder({ data: makeSettings(), error: null })],
      order_fulfillment_state: [
        builder({ data: [frozenRow], error: null }), // loadActiveFulfillmentStates
        resumeUpdate, // resumeFrozen -> updateFulfillmentState
      ],
      orders: [
        builder({
          data: {
            id: "order-1",
            order_number: "HUB-1001",
            status: "new",
            total: 1500,
            shipping_name: "Aisha",
            shipping_phone: "+923001234567",
            shipping_address: "1 Main",
            shipping_city: "Lahore",
            payment_method: "cod",
            customer_id: "customer-1",
            shopify_order_id: null,
            customers: { id: "customer-1", full_name: "Aisha", phone: "+923001234567" },
          },
          error: null,
        }),
      ],
      shipments: [builder({ data: null, error: null })],
      order_fulfillment_events: [builder({ data: null, error: null })], // stage_resumed
    });
    const queue = makeQueue();

    await runFulfillmentAutomationSweep(supabase, queue);

    expect(resumeUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ stage_status: "awaiting_reply", frozen_from_status: null }));
    // The critical assertion: no WhatsApp template was re-sent.
    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
  });

  it("freezes an active row (remembering its wait) when the master switch is off", async () => {
    // Kill-switch semantics: master off must halt in-flight orders too, and
    // must remember what wait each one was in so the resume path (above) can
    // restore it without re-asking.
    const awaitingRow = {
      id: "state-2",
      order_id: "order-2",
      customer_id: "customer-2",
      stage: "verification",
      stage_status: "awaiting_reply",
      frozen_from_status: null,
      awaiting_since: now,
      reminder_24h_sent_at: null,
      reminder_48h_sent_at: null,
      reconsideration_sent_at: null,
      last_inbound_payload: null,
      last_shipment_status: null,
      created_at: now,
      updated_at: now,
    };
    const freezeUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({
      fulfillment_automation_settings: [builder({ data: makeSettings({ enabled: false }), error: null })],
      order_fulfillment_state: [
        builder({ data: [awaitingRow], error: null }),
        freezeUpdate,
      ],
      order_fulfillment_events: [builder({ data: null, error: null })],
    });
    const queue = makeQueue();

    await runFulfillmentAutomationSweep(supabase, queue);

    expect(freezeUpdate.update).toHaveBeenCalledWith(
      expect.objectContaining({ stage_status: "frozen", frozen_from_status: "awaiting_reply" }),
    );
    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
  });

  it("stamps the reminder timestamp even when the WhatsApp send fails, so the same reminder is not re-sent on every subsequent sweep", async () => {
    // Regression pin: a failing sendFulfillmentTemplate used to throw out of
    // sweepAwaitingReply and abort the whole sweep batch. Worse, on the next
    // tick the row still had NULL `reminder_24h_sent_at`, so the sweep would
    // try to re-send the same reminder — an unbounded loop for as long as the
    // send kept failing.
    const overdue = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const overdueRow = {
      id: "state-3",
      order_id: "order-3",
      customer_id: "customer-3",
      stage: "verification",
      stage_status: "awaiting_reply",
      frozen_from_status: null,
      awaiting_since: overdue,
      reminder_24h_sent_at: null,
      reminder_48h_sent_at: null,
      reconsideration_sent_at: null,
      last_inbound_payload: null,
      last_shipment_status: null,
      created_at: overdue,
      updated_at: overdue,
    };
    const stampUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({
      fulfillment_automation_settings: [builder({ data: makeSettings(), error: null })],
      order_fulfillment_state: [
        builder({ data: [overdueRow], error: null }),
        stampUpdate,
      ],
      orders: [
        builder({
          data: {
            id: "order-3",
            order_number: "HUB-1003",
            status: "new",
            total: 1500,
            shipping_name: "Aisha",
            shipping_phone: "+923001234567",
            shipping_address: "1 Main",
            shipping_city: "Lahore",
            payment_method: "cod",
            customer_id: "customer-3",
            shopify_order_id: null,
            customers: { id: "customer-3", full_name: "Aisha", phone: "+923001234567" },
          },
          error: null,
        }),
      ],
      shipments: [builder({ data: null, error: null })],
      // The wa_templates lookup errors — simulates a template that vanished
      // after being wired up.
      wa_templates: [builder({ data: null, error: { message: "template lookup failed" } })],
      order_fulfillment_events: [builder({ data: null, error: null })], // message_send_failed
    });
    const queue = makeQueue();

    await expect(runFulfillmentAutomationSweep(supabase, queue)).resolves.toBeUndefined();

    expect(stampUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ reminder_24h_sent_at: expect.any(String) }));
  });
});
