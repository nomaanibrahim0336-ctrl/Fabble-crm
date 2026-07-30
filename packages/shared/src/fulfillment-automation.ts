/**
 * Order Fulfillment Automation: a single dedicated workflow, independent of
 * the generic `automation_rules` engine (see automations.ts), that walks an
 * order through WhatsApp-button-gated verification, packing authorization,
 * courier booking, dispatch, delivery tracking, and failed-delivery
 * resolution. Controlled by one master on/off switch plus a per-stage
 * switch, all stored on the singleton `fulfillment_automation_settings` row.
 */

export const FULFILLMENT_STAGES = [
  "verification",
  "packing_authorization",
  "courier_booking",
  "dispatch",
  "delivery_tracking",
  "failed_delivery_resolution",
  "completed",
] as const;

export type FulfillmentStage = (typeof FULFILLMENT_STAGES)[number];

export const FULFILLMENT_STAGE_LABELS: Record<FulfillmentStage, string> = {
  verification: "Verification",
  packing_authorization: "Packing Authorization",
  courier_booking: "Courier Booking",
  dispatch: "Dispatch Notification",
  delivery_tracking: "Delivery Tracking",
  failed_delivery_resolution: "Failed-Delivery Resolution",
  completed: "Completed",
};

/**
 * `frozen` vs `blocked` is a deliberate split:
 *  - `frozen` — a toggle (master switch or this stage's own switch) is off.
 *    The sweep resumes the row automatically once it is switched back on.
 *  - `blocked` — the automation hit something it cannot resolve itself (a
 *    missing template, an incomplete shipping address, a courier rejection).
 *    The sweep must never auto-retry these, or a permanently bad address would
 *    re-hit the courier API on every pass forever.
 */
export const FULFILLMENT_STAGE_STATUSES = [
  "awaiting_reply",
  "on_hold_reconsideration",
  "confirmed",
  "not_interested",
  "in_progress",
  "completed",
  "frozen",
  "blocked",
] as const;

export type FulfillmentStageStatus = (typeof FULFILLMENT_STAGE_STATUSES)[number];

/** Statuses the periodic sweep loads and may act on. Mirrors the partial index predicate in the migration. */
export const FULFILLMENT_SWEEPABLE_STATUSES: readonly FulfillmentStageStatus[] = [
  "awaiting_reply",
  "on_hold_reconsideration",
  "in_progress",
  "frozen",
];

/**
 * Every button reply the WhatsApp templates for this workflow may use.
 * Correlation to "which order, which question" comes from looking up the
 * customer's open {@link FulfillmentStage} row, not from the payload itself —
 * so the same 4 generic payloads are reused across every stage's template.
 * Meta template buttons must be created with these exact payload values.
 */
export const FULFILLMENT_BUTTON_PAYLOADS = ["FULFILLMENT_YES", "FULFILLMENT_NO", "FULFILLMENT_CONFIRM", "FULFILLMENT_REJECT"] as const;
export type FulfillmentButtonPayload = (typeof FULFILLMENT_BUTTON_PAYLOADS)[number];

export function isFulfillmentButtonPayload(value: string | null | undefined): value is FulfillmentButtonPayload {
  return !!value && (FULFILLMENT_BUTTON_PAYLOADS as readonly string[]).includes(value);
}

/** Per-stage config column name for the master enable flag on that stage. */
export const FULFILLMENT_STAGE_TOGGLE_COLUMNS: Partial<Record<FulfillmentStage, string>> = {
  verification: "stage_verification_enabled",
  packing_authorization: "stage_packing_enabled",
  courier_booking: "stage_courier_booking_enabled",
  dispatch: "stage_dispatch_enabled",
  delivery_tracking: "stage_delivery_tracking_enabled",
  failed_delivery_resolution: "stage_failed_delivery_enabled",
};

/** Row shape of the singleton `fulfillment_automation_settings` table. */
export interface FulfillmentAutomationSettings {
  id: true;
  enabled: boolean;
  stage_verification_enabled: boolean;
  stage_packing_enabled: boolean;
  stage_courier_booking_enabled: boolean;
  stage_dispatch_enabled: boolean;
  stage_delivery_tracking_enabled: boolean;
  stage_failed_delivery_enabled: boolean;
  reminders_enabled: boolean;
  default_courier: string;
  default_weight_grams: number;
  default_pieces: number;
  template_verification: string | null;
  template_verification_reconsideration: string | null;
  template_packing_auth: string | null;
  template_packing_reconsideration: string | null;
  template_dispatch: string | null;
  template_out_for_delivery: string | null;
  template_delivered: string | null;
  template_failed_delivery: string | null;
  template_failed_delivery_reconsideration: string | null;
  template_not_interested: string | null;
  updated_at: string;
  updated_by: string | null;
}

/** True only when both the master switch and the given stage's own switch are on. */
export function isFulfillmentStageEnabled(settings: FulfillmentAutomationSettings, stage: FulfillmentStage): boolean {
  if (!settings.enabled) return false;
  switch (stage) {
    case "verification":
      return settings.stage_verification_enabled;
    case "packing_authorization":
      return settings.stage_packing_enabled;
    case "courier_booking":
      return settings.stage_courier_booking_enabled;
    case "dispatch":
      return settings.stage_dispatch_enabled;
    case "delivery_tracking":
      return settings.stage_delivery_tracking_enabled;
    case "failed_delivery_resolution":
      return settings.stage_failed_delivery_enabled;
    case "completed":
      return true; // No toggle of its own.
  }
}

/** Row shape of `order_fulfillment_state` — one per order currently (or previously) in the workflow. */
export interface OrderFulfillmentState {
  id: string;
  order_id: string;
  customer_id: string | null;
  stage: FulfillmentStage;
  stage_status: FulfillmentStageStatus;
  /** What the row was doing when a toggle froze it, so resuming restores that wait rather than re-asking. */
  frozen_from_status: FulfillmentStageStatus | null;
  awaiting_since: string | null;
  reminder_24h_sent_at: string | null;
  reminder_48h_sent_at: string | null;
  reconsideration_sent_at: string | null;
  last_inbound_payload: string | null;
  last_shipment_status: string | null;
  created_at: string;
  updated_at: string;
}

/** Event types written to `order_fulfillment_events` — the activity feed's data source. */
export const FULFILLMENT_EVENT_TYPES = [
  "stage_entered",
  "message_sent",
  "button_reply",
  "reminder_sent",
  "reconsideration_sent",
  "verified",
  "on_hold",
  "not_interested",
  "courier_booked",
  "courier_booking_failed",
  "dispatched",
  "out_for_delivery",
  "delivered",
  "failed_attempt",
  "stage_frozen_by_toggle",
  "stage_resumed",
  "stage_blocked",
  "message_send_failed",
  "completed",
] as const;

export type FulfillmentEventType = (typeof FULFILLMENT_EVENT_TYPES)[number];

export const FULFILLMENT_EVENT_LABELS: Record<FulfillmentEventType, string> = {
  stage_entered: "Stage started",
  message_sent: "Message sent",
  button_reply: "Customer replied",
  reminder_sent: "Reminder sent",
  reconsideration_sent: "Reconsideration message sent",
  verified: "Verified",
  on_hold: "On hold",
  not_interested: "Marked Not Interested",
  courier_booked: "Courier booked",
  courier_booking_failed: "Courier booking failed",
  dispatched: "Dispatch notification sent",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  failed_attempt: "Delivery attempt failed",
  stage_frozen_by_toggle: "Frozen (stage disabled)",
  stage_resumed: "Resumed",
  stage_blocked: "Blocked — needs attention",
  message_send_failed: "Message failed to send",
  completed: "Completed",
};

/** Reminder/reconsideration timing (spec: exactly 2 reminders, then permanent silent hold). */
export const FULFILLMENT_REMINDER_24H_MS = 24 * 60 * 60 * 1000;
export const FULFILLMENT_REMINDER_48H_MS = 48 * 60 * 60 * 1000;
/** Reconsideration fires exactly 24h after a first "NO" — separate clock from the no-reply reminders above. */
export const FULFILLMENT_RECONSIDERATION_DELAY_MS = 24 * 60 * 60 * 1000;

export const NOT_INTERESTED_SHOPIFY_TAG = "Not Interested via WhatsApp";
