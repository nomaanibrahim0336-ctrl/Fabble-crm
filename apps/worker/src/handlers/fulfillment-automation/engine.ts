import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import {
  canTransitionOrderStatus,
  codCollectAmount,
  log,
  NOT_INTERESTED_SHOPIFY_TAG,
  type FulfillmentAutomationSettings,
  type FulfillmentStage,
  type MessageSendJob,
  type OrderFulfillmentState,
  type OrderStatus,
} from "@fabble/shared";
import { bookCourierShipment, CourierUnavailableError, UnknownCityError, type BookableCourier } from "@fabble/couriers";

import { stageEnabled } from "./config";
import { sendFulfillmentTemplate, sendFulfillmentText } from "./messaging";
import { addShopifyOrderTag } from "./shopify-tag";
import {
  createFulfillmentState,
  findOpenFulfillmentStateForCustomer,
  getFulfillmentState,
  loadOrderContext,
  logFulfillmentEvent,
  updateFulfillmentState,
  type FulfillmentOrderContext,
} from "./state";

export interface EngineDeps {
  supabase: SupabaseClient;
  messageSendQueue: Queue<MessageSendJob>;
  settings: FulfillmentAutomationSettings;
}

const BOOKABLE_COURIERS: readonly BookableCourier[] = ["leopards", "postex", "tcs", "trax"];

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Advances `orders.status` if the target is a legal forward transition; silently no-ops otherwise (the fulfillment stage is still the source of truth for this workflow). */
async function advanceOrderStatus(supabase: SupabaseClient, orderId: string, from: string, to: OrderStatus): Promise<void> {
  if (!canTransitionOrderStatus(from as OrderStatus, to)) return;
  const { error } = await supabase.from("orders").update({ status: to }).eq("id", orderId);
  if (error) throw new Error(error.message);
  await supabase.from("order_timeline").insert({
    order_id: orderId,
    event: "status_changed",
    detail: { from, to, source: "fulfillment_automation" },
    actor: "fulfillment_automation",
  });
}

/**
 * Starts the workflow for a freshly created order (spec Phase 1 -> 2): if the
 * master switch and Verification stage are both on, and no fulfillment-state
 * row exists yet for this order (idempotent against a redelivered
 * `orders/create` webhook), sends the verification template and opens the
 * `awaiting_reply` window.
 */
export async function startVerification(deps: EngineDeps, orderId: string): Promise<void> {
  if (!stageEnabled(deps.settings, "verification")) {
    log("info", "worker.fulfillment-automation", "verification stage disabled, skipping start", { orderId });
    return;
  }

  const existing = await getFulfillmentState(deps.supabase, orderId);
  if (existing) return;

  const context = await loadOrderContext(deps.supabase, orderId);
  if (!context) {
    log("warn", "worker.fulfillment-automation", "order not found, cannot start verification", { orderId });
    return;
  }
  if (!context.phone) {
    log("info", "worker.fulfillment-automation", "order has no phone, skipping fulfillment automation", { orderId });
    return;
  }
  if (!deps.settings.template_verification) {
    log("error", "worker.fulfillment-automation", "template_verification not configured, cannot start", { orderId });
    return;
  }

  const state = await createFulfillmentState(deps.supabase, orderId, context.customer_id, "verification", "awaiting_reply");
  if (!state) return; // Another delivery already started this order's workflow.

  await logFulfillmentEvent(deps.supabase, orderId, "verification", "stage_entered");
  await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, deps.settings.template_verification);
  await logFulfillmentEvent(deps.supabase, orderId, "verification", "message_sent", { template: deps.settings.template_verification });
}

/** Enters a stage that starts with an outbound message and waits for a reply (verification / packing / failed-delivery ask). */
async function enterAskStage(
  deps: EngineDeps,
  context: FulfillmentOrderContext,
  state: OrderFulfillmentState,
  stage: FulfillmentStage,
  template: string | null,
): Promise<void> {
  if (!template) {
    log("error", "worker.fulfillment-automation", "template not configured for stage, freezing", { orderId: context.order_id, stage });
    await updateFulfillmentState(deps.supabase, state.id, { stage, stage_status: "frozen" });
    await logFulfillmentEvent(deps.supabase, context.order_id, stage, "stage_frozen_by_toggle", { reason: "template_not_configured" });
    return;
  }
  await updateFulfillmentState(deps.supabase, state.id, {
    stage,
    stage_status: "awaiting_reply",
    awaiting_since: new Date().toISOString(),
    reminder_24h_sent_at: null,
    reminder_48h_sent_at: null,
    reconsideration_sent_at: null,
  });
  await logFulfillmentEvent(deps.supabase, context.order_id, stage, "stage_entered");
  await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, template);
  await logFulfillmentEvent(deps.supabase, context.order_id, stage, "message_sent", { template });
}

/** Freezes `state` at `stage` because that stage's own toggle (or the master switch) is off — the "freeze in place" behavior. */
async function freezeAtStage(deps: EngineDeps, orderId: string, state: OrderFulfillmentState, stage: FulfillmentStage): Promise<void> {
  await updateFulfillmentState(deps.supabase, state.id, { stage, stage_status: "frozen" });
  await logFulfillmentEvent(deps.supabase, orderId, stage, "stage_frozen_by_toggle");
}

/** Routes into the next stage, freezing instead if that stage is currently disabled. */
async function enterStage(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState, stage: FulfillmentStage): Promise<void> {
  if (!stageEnabled(deps.settings, stage)) {
    await freezeAtStage(deps, context.order_id, state, stage);
    return;
  }

  switch (stage) {
    case "verification":
      return enterAskStage(deps, context, state, "verification", deps.settings.template_verification);
    case "packing_authorization":
      await advanceOrderStatus(deps.supabase, context.order_id, context.status, "confirmed");
      return enterAskStage(deps, context, state, "packing_authorization", deps.settings.template_packing_auth);
    case "courier_booking":
      await advanceOrderStatus(deps.supabase, context.order_id, "confirmed", "packed");
      return enterCourierBooking(deps, context, state);
    case "failed_delivery_resolution":
      return enterAskStage(deps, context, state, "failed_delivery_resolution", deps.settings.template_failed_delivery);
    case "dispatch":
    case "delivery_tracking":
    case "completed":
      // Not entered through this generic path — see enterDispatch/the sweep's
      // delivery-tracking poll, which handle their own transitions directly.
      return;
  }
}

/** Phase 5: books a courier (no human in the loop) and, on success, immediately proceeds to Dispatch. Never calls the courier again after this — no reschedule/cancel. */
async function enterCourierBooking(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "stage_entered");

  if (!context.shipping_name || !context.shipping_phone || !context.shipping_address || !context.shipping_city) {
    log("error", "worker.fulfillment-automation", "order missing shipping address, cannot auto-book", { orderId: context.order_id });
    await freezeAtStage(deps, context.order_id, state, "courier_booking");
    await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "courier_booking_failed", {
      reason: "incomplete_shipping_address",
    });
    return;
  }

  const courier: BookableCourier = BOOKABLE_COURIERS.includes(deps.settings.default_courier as BookableCourier)
    ? (deps.settings.default_courier as BookableCourier)
    : "leopards";

  // Optimistic-locked claim before calling the courier, mirroring the manual
  // book-courier route: booking is a real, non-cancellable external side
  // effect, so a concurrent manual booking of the same order must not also
  // go through.
  const { data: claimed, error: claimError } = await deps.supabase
    .from("orders")
    .update({ status: "booked" })
    .eq("id", context.order_id)
    .eq("status", "packed")
    .select("id")
    .maybeSingle();
  if (claimError) throw new Error(claimError.message);
  if (!claimed) {
    log("info", "worker.fulfillment-automation", "order already booked/claimed elsewhere, skipping auto-book", { orderId: context.order_id });
    return;
  }

  try {
    const booking = await bookCourierShipment(deps.supabase, courier, {
      consigneeName: context.shipping_name,
      consigneePhone: context.shipping_phone,
      consigneeAddress: context.shipping_address,
      shippingCity: context.shipping_city,
      codAmount: codCollectAmount({ total: context.total, payment_method: context.payment_method }),
      weightGrams: deps.settings.default_weight_grams,
      pieces: deps.settings.default_pieces,
      orderRef: context.order_number ?? context.order_id,
    });

    const { data: shipment, error: shipmentError } = await deps.supabase
      .from("shipments")
      .insert({
        order_id: context.order_id,
        courier,
        cn_number: booking.cnNumber,
        label_url: booking.labelUrl,
        cod_amount: codCollectAmount({ total: context.total, payment_method: context.payment_method }),
        weight_grams: deps.settings.default_weight_grams,
        pieces: deps.settings.default_pieces,
        status: "booked",
        status_raw: "Booked",
      })
      .select("*")
      .single();
    if (shipmentError) throw new Error(shipmentError.message);

    await deps.supabase.from("order_timeline").insert({
      order_id: context.order_id,
      event: "shipment_booked",
      detail: { courier, cn_number: booking.cnNumber, source: "fulfillment_automation" },
      actor: "fulfillment_automation",
    });
    await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "courier_booked", {
      courier,
      cn_number: booking.cnNumber,
    });

    const updatedContext: FulfillmentOrderContext = {
      ...context,
      status: "booked",
      cn_number: booking.cnNumber,
      courier,
      tracking_url: shipment.tracking_url ?? null,
      shipment_status: "booked",
    };
    await enterDispatch(deps, updatedContext, state);
  } catch (err) {
    // Release the claim so the order can be booked manually — the courier
    // call may or may not have gone through; staff resolve from here.
    await deps.supabase.from("orders").update({ status: "packed" }).eq("id", context.order_id).eq("status", "booked");
    const message = err instanceof CourierUnavailableError || err instanceof UnknownCityError ? err.message : errMsg(err);
    log("error", "worker.fulfillment-automation", "auto courier booking failed", { orderId: context.order_id, courier, error: message });
    await freezeAtStage(deps, context.order_id, state, "courier_booking");
    await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "courier_booking_failed", { courier, error: message });
  }
}

/** Phase 5 (pre-packing notification): sends the dispatch message, then immediately starts passive delivery tracking. */
async function enterDispatch(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  if (!stageEnabled(deps.settings, "dispatch")) {
    await freezeAtStage(deps, context.order_id, state, "dispatch");
    return;
  }

  await updateFulfillmentState(deps.supabase, state.id, { stage: "dispatch", stage_status: "in_progress", awaiting_since: null });
  await logFulfillmentEvent(deps.supabase, context.order_id, "dispatch", "stage_entered");

  if (deps.settings.template_dispatch) {
    await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, deps.settings.template_dispatch);
    await logFulfillmentEvent(deps.supabase, context.order_id, "dispatch", "dispatched", { template: deps.settings.template_dispatch });
  }

  await enterDeliveryTracking(deps, context, state);
}

/** Begins (or resumes) passive delivery tracking — no message sent here; the sweep polls `shipments` and reacts to status changes. */
async function enterDeliveryTracking(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  if (!stageEnabled(deps.settings, "delivery_tracking")) {
    await freezeAtStage(deps, context.order_id, state, "delivery_tracking");
    return;
  }
  await updateFulfillmentState(deps.supabase, state.id, {
    stage: "delivery_tracking",
    stage_status: "in_progress",
    awaiting_since: null,
    last_shipment_status: context.shipment_status,
  });
  await logFulfillmentEvent(deps.supabase, context.order_id, "delivery_tracking", "stage_entered", { shipment_status: context.shipment_status });
}

/** True for a button reply meaning "yes" regardless of whether the template used Yes/No or Confirm/Reject buttons. */
function isAffirmative(payload: string): boolean {
  return payload === "FULFILLMENT_YES" || payload === "FULFILLMENT_CONFIRM";
}
function isNegative(payload: string): boolean {
  return payload === "FULFILLMENT_NO" || payload === "FULFILLMENT_REJECT";
}

/** Silent hold: no message, schedule the 24h-later reconsideration via the sweep (see runSweep). */
async function goToReconsideration(deps: EngineDeps, orderId: string, state: OrderFulfillmentState, stage: FulfillmentStage): Promise<void> {
  await updateFulfillmentState(deps.supabase, state.id, {
    stage,
    stage_status: "on_hold_reconsideration",
    awaiting_since: new Date().toISOString(),
    reconsideration_sent_at: null,
  });
  await logFulfillmentEvent(deps.supabase, orderId, stage, "on_hold", { reason: "first_no_reply" });
}

/** Terminal rejection: marks Not Interested, tags the Shopify order (no cancellation), and stops all further automation for this order. */
async function markNotInterested(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState, stage: FulfillmentStage): Promise<void> {
  await updateFulfillmentState(deps.supabase, state.id, { stage, stage_status: "not_interested", awaiting_since: null });
  await logFulfillmentEvent(deps.supabase, context.order_id, stage, "not_interested");
  if (context.shopify_order_id) {
    await addShopifyOrderTag(deps.supabase, context.shopify_order_id, NOT_INTERESTED_SHOPIFY_TAG);
  }
}

/**
 * Routes an inbound WhatsApp button click to whichever order/stage this
 * customer currently has an open (`awaiting_reply` or
 * `on_hold_reconsideration`) fulfillment-state row for. A stray reply with no
 * open row is a no-op (logged, not an error — nothing to correlate it to).
 */
export async function handleFulfillmentButtonReply(deps: EngineDeps, customerId: string, payload: string): Promise<void> {
  const state = await findOpenFulfillmentStateForCustomer(deps.supabase, customerId);
  if (!state) {
    log("info", "worker.fulfillment-automation", "button reply with no open fulfillment state, ignoring", { customerId, payload });
    return;
  }

  const context = await loadOrderContext(deps.supabase, state.order_id);
  if (!context) return;

  await updateFulfillmentState(deps.supabase, state.id, { last_inbound_payload: payload });
  await logFulfillmentEvent(deps.supabase, state.order_id, state.stage, "button_reply", { payload, stage_status: state.stage_status });

  if (!stageEnabled(deps.settings, state.stage)) {
    // Stage was disabled between the ask and this reply — freeze rather than
    // acting on a reply for automation that's currently turned off.
    await freezeAtStage(deps, state.order_id, state, state.stage);
    return;
  }

  const affirmative = isAffirmative(payload);
  const negative = isNegative(payload);
  if (!affirmative && !negative) return;

  if (state.stage_status === "awaiting_reply") {
    if (negative) return goToReconsideration(deps, state.order_id, state, state.stage);
    if (!affirmative) return;
    return handleAffirmative(deps, context, state);
  }

  if (state.stage_status === "on_hold_reconsideration") {
    if (negative) return markNotInterested(deps, context, state, state.stage);
    if (!affirmative) return;
    return handleReconsiderationConfirm(deps, context, state);
  }
}

/** First-ask "YES"/"CONFIRM" — advances the workflow forward from whichever stage asked. */
async function handleAffirmative(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  switch (state.stage) {
    case "verification":
      await advanceOrderStatus(deps.supabase, context.order_id, context.status, "confirmed");
      await logFulfillmentEvent(deps.supabase, context.order_id, "verification", "verified");
      return enterStage(deps, { ...context, status: "confirmed" }, state, "packing_authorization");
    case "packing_authorization":
      return enterStage(deps, context, state, "courier_booking");
    case "failed_delivery_resolution":
      await sendFulfillmentText(
        deps.supabase,
        deps.messageSendQueue,
        context,
        "Thank you. The courier will attempt delivery again on the next working day.",
      );
      return enterDeliveryTracking(deps, context, state);
    default:
      return;
  }
}

/** Reconsideration "CONFIRM" (24h after a first "NO") — reverts to the affirmative path for the stage it was raised from. */
async function handleReconsiderationConfirm(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  return handleAffirmative(deps, context, state);
}

export { enterStage, enterDeliveryTracking, freezeAtStage };
