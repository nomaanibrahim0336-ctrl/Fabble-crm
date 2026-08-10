import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import {
  canTransitionOrderStatus,
  codCollectAmount,
  log,
  NOT_INTERESTED_SHOPIFY_TAG,
  type FulfillmentAutomationSettings,
  type FulfillmentStage,
  type FulfillmentStageStatus,
  type MessageSendJob,
  type OrderFulfillmentState,
  type OrderStatus,
  type SyncQueueJob,
} from "@fabble/shared";
import { bookCourierShipment, CourierUnavailableError, UnknownCityError, type BookableCourier } from "@fabble/couriers";

import { enqueueCourierSyncOnActivity } from "../sync-always-live";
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
  /** Optional — when set, auto-book pulses always-live courier catch-up. */
  syncJobsQueue?: Queue<SyncQueueJob>;
  settings: FulfillmentAutomationSettings;
}

const BOOKABLE_COURIERS: readonly BookableCourier[] = ["leopards", "postex", "tcs", "trax"];

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Advances `orders.status` if the target is a legal forward transition from
 * the order's real current status. Returns whether the transition was
 * applied — callers use `false` to detect that the order has drifted (e.g.
 * been cancelled) and must not continue the workflow on it.
 *
 * `from` MUST be the order's actual current status, never an assumed one: the
 * write is guarded by `.eq("status", from)` as well as by the transition
 * table, so a stale or hardcoded `from` can neither smuggle an illegal
 * transition past the guard nor clobber a status something else just changed.
 */
async function advanceOrderStatus(supabase: SupabaseClient, orderId: string, from: string, to: OrderStatus): Promise<boolean> {
  if (from === to) return true;
  if (!canTransitionOrderStatus(from as OrderStatus, to)) return false;
  const { data, error } = await supabase
    .from("orders")
    .update({ status: to })
    .eq("id", orderId)
    .eq("status", from)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return false; // Someone else moved the order first — leave their status alone.
  await supabase.from("order_timeline").insert({
    order_id: orderId,
    event: "status_changed",
    detail: { from, to, source: "fulfillment_automation" },
    actor: "fulfillment_automation",
  });
  return true;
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
  // See enterAskStage: on send failure the row must not be left claiming the
  // customer was asked, since the BullMQ retry returns early on the existing
  // state row and can never re-send.
  if (!(await trySend(deps, context, "verification", deps.settings.template_verification))) {
    await blockAtStage(deps, orderId, state, "verification", {
      reason: "message_send_failed",
      template: deps.settings.template_verification,
    });
  }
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
    log("error", "worker.fulfillment-automation", "template not configured for stage, blocking", { orderId: context.order_id, stage });
    await blockAtStage(deps, context.order_id, state, stage, { reason: "template_not_configured" });
    return;
  }
  await updateFulfillmentState(deps.supabase, state.id, {
    stage,
    stage_status: "awaiting_reply",
    frozen_from_status: null,
    awaiting_since: new Date().toISOString(),
    reminder_24h_sent_at: null,
    reminder_48h_sent_at: null,
    reconsideration_sent_at: null,
  });
  await logFulfillmentEvent(deps.supabase, context.order_id, stage, "stage_entered");
  // The state row is written before the send so a crash mid-send can never
  // lose the fact that this stage was entered. If the send itself fails the
  // row would otherwise sit in `awaiting_reply` waiting on a question the
  // customer never received -- and the BullMQ retry cannot fix that, because
  // the retry sees the row already exists and returns early. Block instead,
  // so it surfaces on the activity feed rather than silently stalling.
  if (!(await trySend(deps, context, stage, template))) {
    await blockAtStage(deps, context.order_id, state, stage, { reason: "message_send_failed", template });
  }
}

/**
 * Sends a stage's template, returning false (rather than throwing) when the
 * send fails, so callers can mark the row `blocked` instead of leaving it in a
 * state that claims a customer was asked something they never received.
 */
async function trySend(deps: EngineDeps, context: FulfillmentOrderContext, stage: FulfillmentStage, template: string): Promise<boolean> {
  try {
    await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, template);
    await logFulfillmentEvent(deps.supabase, context.order_id, stage, "message_sent", { template });
    return true;
  } catch (err) {
    const message = errMsg(err);
    log("error", "worker.fulfillment-automation", "failed to send stage template", { orderId: context.order_id, stage, template, error: message });
    await logFulfillmentEvent(deps.supabase, context.order_id, stage, "message_send_failed", { template, error: message });
    return false;
  }
}

/**
 * Freezes `state` at `stage` because a toggle (this stage's own switch, or the
 * master switch) is off — the "freeze in place" behavior. Resumable: the sweep
 * picks frozen rows back up as soon as the toggle goes back on.
 *
 * `restoreTo` is what the row should go back to on resume. Pass the row's
 * current `stage_status` when freezing a stage already under way (so resuming
 * restores that exact wait without re-sending the message the customer
 * already got), or `null` when freezing a stage that was never entered (so
 * resuming enters it properly and sends its opening message for the first
 * time).
 */
async function freezeAtStage(
  deps: EngineDeps,
  orderId: string,
  state: OrderFulfillmentState,
  stage: FulfillmentStage,
  restoreTo: FulfillmentStageStatus | null = null,
): Promise<void> {
  if (state.stage_status === "frozen") return; // Already frozen — don't clobber the remembered restore point.
  await updateFulfillmentState(deps.supabase, state.id, { stage, stage_status: "frozen", frozen_from_status: restoreTo });
  await logFulfillmentEvent(deps.supabase, orderId, stage, "stage_frozen_by_toggle", { restore_to: restoreTo });
}

/**
 * Marks `state` as needing human attention. Unlike {@link freezeAtStage} the
 * sweep never auto-resumes a blocked row: these are failures the automation
 * cannot fix by retrying (no template configured, incomplete shipping
 * address, courier rejected the booking), and retrying them on a 15-minute
 * loop would re-hit the courier API — or re-fail identically — forever.
 */
async function blockAtStage(
  deps: EngineDeps,
  orderId: string,
  state: OrderFulfillmentState,
  stage: FulfillmentStage,
  detail: Record<string, unknown>,
): Promise<void> {
  await updateFulfillmentState(deps.supabase, state.id, { stage, stage_status: "blocked", frozen_from_status: null });
  await logFulfillmentEvent(deps.supabase, orderId, stage, "stage_blocked", detail);
}

/**
 * Resumes a row the sweep found `frozen` once its toggle is back on.
 *
 * A stage whose customer-facing message already went out before the freeze is
 * restored to exactly the wait it was in (`awaiting_reply` /
 * `on_hold_reconsideration`) rather than re-entered — re-entering would re-send
 * that message and reset the 24h/48h reminder clock, so every toggle off/on
 * cycle would blast a duplicate ask at every in-flight customer.
 */
async function resumeFrozen(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  const restore = state.frozen_from_status;
  if (restore === "awaiting_reply" || restore === "on_hold_reconsideration") {
    await updateFulfillmentState(deps.supabase, state.id, { stage_status: restore, frozen_from_status: null });
    await logFulfillmentEvent(deps.supabase, context.order_id, state.stage, "stage_resumed", { restored: restore });
    return;
  }
  // Never entered (or was a non-waiting stage) — enter it properly now.
  await logFulfillmentEvent(deps.supabase, context.order_id, state.stage, "stage_resumed", { restored: null });
  await enterStage(deps, context, { ...state, stage_status: "in_progress", frozen_from_status: null }, state.stage);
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
      // `context.status` — never a hardcoded assumption. Passing a literal
      // "confirmed" here made the transition guard check confirmed->packed
      // (always legal) instead of the order's real status->packed, so an order
      // sitting in any status at all got force-written to `packed`.
      await advanceOrderStatus(deps.supabase, context.order_id, context.status, "packed");
      return enterCourierBooking(deps, context, state);
    case "failed_delivery_resolution":
      return enterAskStage(deps, context, state, "failed_delivery_resolution", deps.settings.template_failed_delivery);
    case "dispatch":
      return enterDispatch(deps, context, state);
    case "delivery_tracking":
      return enterDeliveryTracking(deps, context, state);
    case "completed":
      return;
  }
}

/** Phase 5: books a courier (no human in the loop) and, on success, immediately proceeds to Dispatch. Never calls the courier again after this — no reschedule/cancel. */
async function enterCourierBooking(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "stage_entered");

  if (!context.shipping_name || !context.shipping_phone || !context.shipping_address || !context.shipping_city) {
    log("error", "worker.fulfillment-automation", "order missing shipping address, cannot auto-book", { orderId: context.order_id });
    await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "courier_booking_failed", {
      reason: "incomplete_shipping_address",
    });
    await blockAtStage(deps, context.order_id, state, "courier_booking", { reason: "incomplete_shipping_address" });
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
    // Lost the claim. Returning here used to leave the state row still
    // reading `packing_authorization` / `awaiting_reply`, so the sweep kept
    // sending packing reminders to a customer who had already confirmed.
    // Resolve the row instead: if a shipment exists the order was booked by
    // someone else (a manual booking) and this workflow should simply follow
    // it into delivery tracking; if not, the order was not in `packed` and
    // needs a human.
    const latest = await loadOrderContext(deps.supabase, context.order_id);
    if (latest?.shipment_status) {
      log("info", "worker.fulfillment-automation", "order booked elsewhere, following into delivery tracking", {
        orderId: context.order_id,
      });
      await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "courier_booked", {
        source: "external",
        cn_number: latest.cn_number,
        courier: latest.courier,
      });
      await enterDeliveryTracking(deps, latest, state);
      return;
    }
    log("error", "worker.fulfillment-automation", "could not claim order for auto-booking", {
      orderId: context.order_id,
      status: latest?.status ?? null,
    });
    await blockAtStage(deps, context.order_id, state, "courier_booking", {
      reason: "order_not_in_packed_status",
      status: latest?.status ?? null,
    });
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

    if (deps.syncJobsQueue) {
      await enqueueCourierSyncOnActivity(deps.supabase, deps.syncJobsQueue);
    }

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
    await logFulfillmentEvent(deps.supabase, context.order_id, "courier_booking", "courier_booking_failed", { courier, error: message });
    // `blocked`, not `frozen`: a frozen row is auto-resumed by the next sweep,
    // which for a permanently-unbookable order (unknown city, bad address)
    // would re-hit the courier API every 15 minutes forever.
    await blockAtStage(deps, context.order_id, state, "courier_booking", { reason: "courier_booking_failed", courier, error: message });
  }
}

/** Phase 5 (pre-packing notification): sends the dispatch message, then immediately starts passive delivery tracking. */
async function enterDispatch(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  if (!stageEnabled(deps.settings, "dispatch")) {
    await freezeAtStage(deps, context.order_id, state, "dispatch");
    return;
  }

  await updateFulfillmentState(deps.supabase, state.id, {
    stage: "dispatch",
    stage_status: "in_progress",
    frozen_from_status: null,
    awaiting_since: null,
  });
  await logFulfillmentEvent(deps.supabase, context.order_id, "dispatch", "stage_entered");

  // A failed dispatch notification must not strand the order: the courier is
  // already booked and the parcel is moving, so tracking continues either way
  // (the failure is logged by trySend for the activity feed).
  if (deps.settings.template_dispatch && (await trySend(deps, context, "dispatch", deps.settings.template_dispatch))) {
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
    frozen_from_status: null,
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
    frozen_from_status: null,
    awaiting_since: new Date().toISOString(),
    reconsideration_sent_at: null,
  });
  await logFulfillmentEvent(deps.supabase, orderId, stage, "on_hold", { reason: "first_no_reply" });
}

/**
 * Terminal rejection: marks Not Interested, tags the Shopify order (no
 * cancellation), sends the optional "Not Interested" acknowledgement template
 * if one is configured, and stops all further automation for this order.
 */
async function markNotInterested(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState, stage: FulfillmentStage): Promise<void> {
  await updateFulfillmentState(deps.supabase, state.id, {
    stage,
    stage_status: "not_interested",
    frozen_from_status: null,
    awaiting_since: null,
  });
  await logFulfillmentEvent(deps.supabase, context.order_id, stage, "not_interested");
  if (deps.settings.template_not_interested) {
    // Best-effort acknowledgement — failure here must not undo the terminal
    // status write above (the customer's REJECT is a decision, not a message).
    await trySend(deps, context, stage, deps.settings.template_not_interested);
  }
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
    // acting on a reply for automation that's currently turned off. The ask
    // for this stage already went out, so remember the wait we were in: on
    // resume the row returns to it instead of re-asking the customer.
    await freezeAtStage(deps, state.order_id, state, state.stage, state.stage_status);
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
    case "verification": {
      // If the order drifted (was cancelled between context load and this
      // reply, or an out-of-band actor already advanced it past `new`), the
      // status transition is refused and the workflow must not silently
      // claim "verified" or move on to packing — that would send a customer a
      // packing-authorization ask for an order the store had cancelled.
      const advanced = await advanceOrderStatus(deps.supabase, context.order_id, context.status, "confirmed");
      if (!advanced) {
        await blockAtStage(deps, context.order_id, state, "verification", {
          reason: "order_status_drift",
          expected_from: context.status,
          target: "confirmed",
        });
        return;
      }
      await logFulfillmentEvent(deps.supabase, context.order_id, "verification", "verified");
      return enterStage(deps, { ...context, status: "confirmed" }, state, "packing_authorization");
    }
    case "packing_authorization":
      return enterStage(deps, context, state, "courier_booking");
    case "failed_delivery_resolution":
      // Best-effort acknowledgement; failing to send this must not undo the
      // customer's decision to keep the order (the courier retries either way).
      try {
        await sendFulfillmentText(
          deps.supabase,
          deps.messageSendQueue,
          context,
          "Thank you. The courier will attempt delivery again on the next working day.",
        );
      } catch (err) {
        log("error", "worker.fulfillment-automation", "failed to send failed-delivery ack", {
          orderId: context.order_id,
          error: errMsg(err),
        });
      }
      return enterDeliveryTracking(deps, context, state);
    default:
      return;
  }
}

/** Reconsideration "CONFIRM" (24h after a first "NO") — reverts to the affirmative path for the stage it was raised from. */
async function handleReconsiderationConfirm(deps: EngineDeps, context: FulfillmentOrderContext, state: OrderFulfillmentState): Promise<void> {
  return handleAffirmative(deps, context, state);
}

export { enterStage, enterDeliveryTracking, freezeAtStage, blockAtStage, resumeFrozen };
