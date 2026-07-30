import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import {
  FULFILLMENT_REMINDER_24H_MS,
  FULFILLMENT_REMINDER_48H_MS,
  FULFILLMENT_RECONSIDERATION_DELAY_MS,
  log,
  type MessageSendJob,
  type OrderFulfillmentState,
} from "@fabble/shared";

import { loadFulfillmentSettings, stageEnabled } from "./config";
import { enterDeliveryTracking, enterStage, freezeAtStage, type EngineDeps } from "./engine";
import { sendFulfillmentTemplate } from "./messaging";
import { loadActiveFulfillmentStates, loadOrderContext, logFulfillmentEvent, updateFulfillmentState } from "./state";

function reconsiderationTemplateFor(settings: { template_verification_reconsideration: string | null; template_packing_reconsideration: string | null; template_failed_delivery_reconsideration: string | null }, stage: string): string | null {
  switch (stage) {
    case "verification":
      return settings.template_verification_reconsideration;
    case "packing_authorization":
      return settings.template_packing_reconsideration;
    case "failed_delivery_resolution":
      return settings.template_failed_delivery_reconsideration;
    default:
      return null;
  }
}

function askTemplateFor(settings: { template_verification: string | null; template_packing_auth: string | null; template_failed_delivery: string | null }, stage: string): string | null {
  switch (stage) {
    case "verification":
      return settings.template_verification;
    case "packing_authorization":
      return settings.template_packing_auth;
    case "failed_delivery_resolution":
      return settings.template_failed_delivery;
    default:
      return null;
  }
}

/**
 * The Order Fulfillment Automation's single periodic sweep pass. Runs every
 * {@link FULFILLMENT_AUTOMATION_SWEEP_CRON}. Three jobs in one pass so the
 * workflow needs no dedicated always-on Worker:
 *
 *  1. Master switch off -> freeze every active row in place (true kill
 *     switch: in-flight orders pause too, not just new ones).
 *  2. `awaiting_reply` rows: send the 24h reminder, then the 48h reminder
 *     (re-sending the same ask), then go permanently silent.
 *  3. `on_hold_reconsideration` rows: 24h after the silent first "NO", send
 *     the one reconsideration message.
 *  4. `frozen` rows: resume (re-enter their stage) the moment their stage's
 *     toggle is switched back on.
 *  5. `in_progress` delivery-tracking rows: poll the order's latest shipment
 *     status and react (out-for-delivery / delivered / failed-attempt).
 */
export async function runFulfillmentAutomationSweep(supabase: SupabaseClient, messageSendQueue: Queue<MessageSendJob>): Promise<void> {
  const settings = await loadFulfillmentSettings(supabase);
  const rows = await loadActiveFulfillmentStates(supabase);
  if (rows.length === 0) return;

  const deps = { supabase, messageSendQueue, settings };
  const now = Date.now();
  let frozen = 0;
  let resumed = 0;
  let reminded = 0;
  let reconsidered = 0;
  let tracked = 0;

  for (const row of rows) {
    try {
      if (!settings.enabled) {
        if (row.stage_status !== "frozen") {
          await freezeAtStage(deps, row.order_id, row, row.stage);
          frozen++;
        }
        continue;
      }

      if (!stageEnabled(settings, row.stage)) {
        if (row.stage_status !== "frozen") {
          await freezeAtStage(deps, row.order_id, row, row.stage);
          frozen++;
        }
        continue;
      }

      if (row.stage_status === "frozen") {
        const context = await loadOrderContext(supabase, row.order_id);
        if (!context) continue;
        if (row.stage === "delivery_tracking") {
          await enterDeliveryTracking(deps, context, row);
        } else {
          await enterStage(deps, context, row, row.stage);
        }
        resumed++;
        continue;
      }

      if (row.stage_status === "awaiting_reply") {
        await sweepAwaitingReply(deps, row, now);
        reminded++;
        continue;
      }

      if (row.stage_status === "on_hold_reconsideration") {
        const acted = await sweepReconsideration(deps, row, now);
        if (acted) reconsidered++;
        continue;
      }

      if (row.stage_status === "in_progress" && row.stage === "delivery_tracking") {
        const acted = await sweepDeliveryTracking(deps, row);
        if (acted) tracked++;
        continue;
      }
    } catch (err) {
      log("error", "worker.fulfillment-automation", "sweep failed for row, continuing with the rest", {
        stateId: row.id,
        orderId: row.order_id,
        stage: row.stage,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  log("info", "worker.fulfillment-automation", "sweep complete", { scanned: rows.length, frozen, resumed, reminded, reconsidered, tracked });
}

async function sweepAwaitingReply(deps: EngineDeps, row: OrderFulfillmentState, now: number): Promise<void> {
  if (!deps.settings.reminders_enabled) return;
  if (!row.awaiting_since) return;
  const elapsed = now - new Date(row.awaiting_since).getTime();

  if (elapsed >= FULFILLMENT_REMINDER_48H_MS && !row.reminder_48h_sent_at) {
    const template = askTemplateFor(deps.settings, row.stage);
    if (!template) return;
    const context = await loadOrderContext(deps.supabase, row.order_id);
    if (!context) return;
    await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, template);
    await updateFulfillmentState(deps.supabase, row.id, { reminder_48h_sent_at: new Date().toISOString() });
    await logFulfillmentEvent(deps.supabase, row.order_id, row.stage, "reminder_sent", { hours: 48 });
    return;
  }

  if (elapsed >= FULFILLMENT_REMINDER_24H_MS && !row.reminder_24h_sent_at) {
    const template = askTemplateFor(deps.settings, row.stage);
    if (!template) return;
    const context = await loadOrderContext(deps.supabase, row.order_id);
    if (!context) return;
    await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, template);
    await updateFulfillmentState(deps.supabase, row.id, { reminder_24h_sent_at: new Date().toISOString() });
    await logFulfillmentEvent(deps.supabase, row.order_id, row.stage, "reminder_sent", { hours: 24 });
  }
  // Both reminders already sent (or not yet due) -> permanent silent hold, no further action.
}

async function sweepReconsideration(deps: EngineDeps, row: OrderFulfillmentState, now: number): Promise<boolean> {
  if (!deps.settings.reminders_enabled) return false;
  if (row.reconsideration_sent_at) return false; // Already sent -> waits indefinitely for a reply, no further sweep action.
  if (!row.awaiting_since) return false;
  const elapsed = now - new Date(row.awaiting_since).getTime();
  if (elapsed < FULFILLMENT_RECONSIDERATION_DELAY_MS) return false;

  const template = reconsiderationTemplateFor(deps.settings, row.stage);
  if (!template) return false;
  const context = await loadOrderContext(deps.supabase, row.order_id);
  if (!context) return false;

  await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, template);
  await updateFulfillmentState(deps.supabase, row.id, { reconsideration_sent_at: new Date().toISOString() });
  await logFulfillmentEvent(deps.supabase, row.order_id, row.stage, "reconsideration_sent");
  return true;
}

const DELIVERY_MESSAGE_EVENT = { out_for_delivery: "out_for_delivery", delivered: "delivered", failed_attempt: "failed_attempt" } as const;

/** Polls the order's latest shipment status and reacts if it has moved since this row last saw it — the Dispatch/Delivery-Tracking backstop (see the module doc in courier-tracking-poll.ts for why polling, not push, drives this). */
async function sweepDeliveryTracking(deps: EngineDeps, row: OrderFulfillmentState): Promise<boolean> {
  const context = await loadOrderContext(deps.supabase, row.order_id);
  if (!context || !context.shipment_status) return false;
  if (context.shipment_status === row.last_shipment_status) return false;

  if (context.shipment_status === "out_for_delivery") {
    if (deps.settings.template_out_for_delivery) {
      await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, deps.settings.template_out_for_delivery);
    }
    await updateFulfillmentState(deps.supabase, row.id, { last_shipment_status: context.shipment_status });
    await logFulfillmentEvent(deps.supabase, row.order_id, "delivery_tracking", DELIVERY_MESSAGE_EVENT.out_for_delivery);
    return true;
  }

  if (context.shipment_status === "delivered") {
    if (deps.settings.template_delivered) {
      await sendFulfillmentTemplate(deps.supabase, deps.messageSendQueue, context, deps.settings.template_delivered);
    }
    await updateFulfillmentState(deps.supabase, row.id, {
      stage: "completed",
      stage_status: "completed",
      last_shipment_status: context.shipment_status,
    });
    await logFulfillmentEvent(deps.supabase, row.order_id, "delivery_tracking", DELIVERY_MESSAGE_EVENT.delivered);
    await logFulfillmentEvent(deps.supabase, row.order_id, "completed", "completed");
    return true;
  }

  if (context.shipment_status === "failed_attempt") {
    await updateFulfillmentState(deps.supabase, row.id, { last_shipment_status: context.shipment_status });
    await logFulfillmentEvent(deps.supabase, row.order_id, "delivery_tracking", DELIVERY_MESSAGE_EVENT.failed_attempt);
    await enterStage(deps, context, row, "failed_delivery_resolution");
    return true;
  }

  // Any other shipment status (booked/in_transit/returning/returned/cancelled)
  // isn't customer-facing for this workflow -- just track it so the next
  // relevant transition is still detected as "changed".
  await updateFulfillmentState(deps.supabase, row.id, { last_shipment_status: context.shipment_status });
  return false;
}
