import { describe, expect, it, vi } from "vitest";
import type { FulfillmentAutomationSettings } from "@fabble/shared";

import { handleFulfillmentButtonReply, type EngineDeps } from "./engine";

/** A minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "in", "order", "limit", "insert", "update"]) b[method] = vi.fn(self);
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

const openVerificationState = {
  id: "state-1",
  order_id: "order-1",
  customer_id: "customer-1",
  stage: "verification",
  stage_status: "awaiting_reply",
  frozen_from_status: null,
  awaiting_since: new Date().toISOString(),
  reminder_24h_sent_at: null,
  reminder_48h_sent_at: null,
  reconsideration_sent_at: null,
  last_inbound_payload: null,
  last_shipment_status: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

const orderRow = {
  id: "order-1",
  order_number: "HUB-1001",
  status: "new",
  total: 1500,
  shipping_name: "Aisha Khan",
  shipping_phone: "+923001234567",
  shipping_address: "123 Main St",
  shipping_city: "Lahore",
  payment_method: "cod",
  customer_id: "customer-1",
  shopify_order_id: "999",
  customers: { id: "customer-1", full_name: "Aisha Khan", phone: "+923001234567" },
};

function makeQueue() {
  const add = vi.fn().mockResolvedValue(undefined);
  return { add } as never;
}

describe("handleFulfillmentButtonReply", () => {
  it("is a no-op when the customer has no open (awaiting-reply) fulfillment state", async () => {
    const supabase = makeSupabase({ order_fulfillment_state: [builder({ data: null, error: null })] });
    const deps: EngineDeps = { supabase, messageSendQueue: makeQueue(), settings: makeSettings() };

    await expect(handleFulfillmentButtonReply(deps, "customer-1", "FULFILLMENT_YES")).resolves.toBeUndefined();
  });

  it("YES to verification advances the order to 'confirmed', enters Packing Authorization, and sends its ask template", async () => {
    const supabase = makeSupabase({
      order_fulfillment_state: [
        builder({ data: openVerificationState, error: null }), // findOpenFulfillmentStateForCustomer
        builder({ data: null, error: null }), // updateFulfillmentState: last_inbound_payload
        builder({ data: null, error: null }), // updateFulfillmentState: enter packing_authorization
      ],
      orders: [
        builder({ data: orderRow, error: null }), // loadOrderContext
        // advanceOrderStatus new -> confirmed is now guarded by
        // `.eq("status", from).select("id").maybeSingle()`, so we must return
        // a non-null row here to indicate the guarded UPDATE actually
        // affected the order (i.e. the status hadn't drifted). A null response
        // here means "someone else moved it first" and drops us into the
        // block-order-drift branch instead.
        builder({ data: { id: "order-1" }, error: null }),
      ],
      shipments: [builder({ data: null, error: null })], // loadOrderContext's latest-shipment lookup
      order_timeline: [builder({ data: null, error: null })], // advanceOrderStatus's timeline row
      order_fulfillment_events: [
        builder({ data: null, error: null }), // button_reply
        builder({ data: null, error: null }), // verified
        builder({ data: null, error: null }), // stage_entered (packing_authorization)
        builder({ data: null, error: null }), // message_sent
      ],
      wa_templates: [builder({ data: { name: "packing_authorization", language: "en", variables: [] }, error: null })],
      conversations: [builder({ data: { id: "conv-1" }, error: null })],
      messages: [builder({ data: { id: "msg-1" }, error: null })],
    });
    const queue = makeQueue();
    const deps: EngineDeps = { supabase, messageSendQueue: queue, settings: makeSettings() };

    await handleFulfillmentButtonReply(deps, "customer-1", "FULFILLMENT_YES");

    expect((queue as { add: ReturnType<typeof vi.fn> }).add).toHaveBeenCalledTimes(1);
  });

  it("NO to verification is silent — no template is sent, and the row moves to on_hold_reconsideration", async () => {
    const stateUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({
      order_fulfillment_state: [
        builder({ data: openVerificationState, error: null }), // findOpenFulfillmentStateForCustomer
        builder({ data: null, error: null }), // updateFulfillmentState: last_inbound_payload
        stateUpdate, // goToReconsideration's updateFulfillmentState
      ],
      orders: [builder({ data: orderRow, error: null })], // loadOrderContext
      shipments: [builder({ data: null, error: null })],
      order_fulfillment_events: [
        builder({ data: null, error: null }), // button_reply
        builder({ data: null, error: null }), // on_hold
      ],
    });
    const queue = makeQueue();
    const deps: EngineDeps = { supabase, messageSendQueue: queue, settings: makeSettings() };

    await handleFulfillmentButtonReply(deps, "customer-1", "FULFILLMENT_NO");

    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
    expect(stateUpdate.update).toHaveBeenCalledWith(
      expect.objectContaining({ stage_status: "on_hold_reconsideration" }),
    );
  });

  it("REJECT during reconsideration marks Not Interested and does not touch Shopify when the order has no shopify_order_id", async () => {
    const reconsiderationState = { ...openVerificationState, stage_status: "on_hold_reconsideration" };
    const orderNoShopify = { ...orderRow, shopify_order_id: null };
    const notInterestedUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({
      order_fulfillment_state: [
        builder({ data: reconsiderationState, error: null }),
        builder({ data: null, error: null }), // last_inbound_payload
        notInterestedUpdate, // markNotInterested's updateFulfillmentState
      ],
      orders: [builder({ data: orderNoShopify, error: null })],
      shipments: [builder({ data: null, error: null })],
      order_fulfillment_events: [
        builder({ data: null, error: null }), // button_reply
        builder({ data: null, error: null }), // not_interested
      ],
    });
    const queue = makeQueue();
    const deps: EngineDeps = { supabase, messageSendQueue: queue, settings: makeSettings() };

    await handleFulfillmentButtonReply(deps, "customer-1", "FULFILLMENT_REJECT");

    expect(notInterestedUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ stage_status: "not_interested" }));
    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
  });

  it("freezes the row (remembering awaiting_reply as the restore point) when the stage was disabled between the ask and this reply, so resume does not re-send the ask", async () => {
    const frozenUpdate = builder({ data: null, error: null });
    const supabase = makeSupabase({
      order_fulfillment_state: [
        builder({ data: openVerificationState, error: null }),
        builder({ data: null, error: null }), // last_inbound_payload
        frozenUpdate, // freezeAtStage
      ],
      orders: [builder({ data: orderRow, error: null })],
      shipments: [builder({ data: null, error: null })],
      order_fulfillment_events: [
        builder({ data: null, error: null }), // button_reply
        builder({ data: null, error: null }), // stage_frozen_by_toggle
      ],
    });
    const queue = makeQueue();
    const deps: EngineDeps = { supabase, messageSendQueue: queue, settings: makeSettings({ stage_verification_enabled: false }) };

    await handleFulfillmentButtonReply(deps, "customer-1", "FULFILLMENT_YES");

    // Regression pin: without `frozen_from_status`, the sweep's resume path
    // used to call enterStage() on a frozen row, re-sending the verification
    // ask every time an ops toggle was turned off/on. It must be stored so
    // resume can restore the exact wait (`awaiting_reply`) instead of
    // re-entering the stage.
    expect(frozenUpdate.update).toHaveBeenCalledWith(
      expect.objectContaining({ stage_status: "frozen", frozen_from_status: "awaiting_reply" }),
    );
    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
  });

  it("blocks (instead of silently advancing) when a YES arrives for an order whose status has drifted — e.g. already cancelled elsewhere", async () => {
    // Regression pin: two combined defects.
    // 1) advanceOrderStatus used to `.update({status})` without an
    //    `.eq("status", from)` guard, so any race that changed the order's
    //    status between context load and status write would be silently
    //    clobbered by the workflow's expected next status.
    // 2) Even after guarding the write, the caller still logged "verified"
    //    and entered Packing Authorization on the drifted order, sending
    //    the customer a packing-authorization ask for an order the store
    //    had cancelled.
    const cancelledOrder = { ...orderRow, status: "cancelled" };
    const blockUpdate = builder({ data: null, error: null }); // blockAtStage's updateFulfillmentState
    const supabase = makeSupabase({
      order_fulfillment_state: [
        builder({ data: openVerificationState, error: null }),
        builder({ data: null, error: null }), // last_inbound_payload
        blockUpdate,
      ],
      orders: [
        builder({ data: cancelledOrder, error: null }), // loadOrderContext
      ],
      shipments: [builder({ data: null, error: null })],
      order_fulfillment_events: [
        builder({ data: null, error: null }), // button_reply
        builder({ data: null, error: null }), // stage_blocked
      ],
    });
    const queue = makeQueue();
    const deps: EngineDeps = { supabase, messageSendQueue: queue, settings: makeSettings() };

    await handleFulfillmentButtonReply(deps, "customer-1", "FULFILLMENT_YES");

    expect(blockUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ stage_status: "blocked" }));
    // Critically: no messageSendQueue.add call — the customer must NOT receive
    // a packing-authorization ask for a cancelled order.
    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
  });
});
