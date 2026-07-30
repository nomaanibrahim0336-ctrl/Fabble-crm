import type { SupabaseClient } from "@supabase/supabase-js";
import { FULFILLMENT_SWEEPABLE_STATUSES, type FulfillmentEventType, type FulfillmentStage, type FulfillmentStageStatus, type OrderFulfillmentState } from "@fabble/shared";

/** Minimal order + customer + latest-shipment data the engine needs at every step. */
export interface FulfillmentOrderContext {
  order_id: string;
  order_number: string | null;
  status: string;
  total: number | null;
  shipping_name: string | null;
  shipping_phone: string | null;
  shipping_address: string | null;
  shipping_city: string | null;
  payment_method: string | null;
  customer_id: string | null;
  customer_name: string | null;
  phone: string | null;
  shopify_order_id: string | null;
  cn_number: string | null;
  courier: string | null;
  tracking_url: string | null;
  shipment_status: string | null;
}

interface OrderRow {
  id: string;
  order_number: string | null;
  status: string;
  total: number | null;
  shipping_name: string | null;
  shipping_phone: string | null;
  shipping_address: string | null;
  shipping_city: string | null;
  payment_method: string | null;
  customer_id: string | null;
  shopify_order_id: string | null;
  customers: { id: string; full_name: string | null; phone: string | null } | { id: string; full_name: string | null; phone: string | null }[] | null;
}

interface ShipmentRow {
  courier: string;
  cn_number: string | null;
  status: string | null;
  tracking_url: string | null;
}

/** Loads the order/customer/latest-shipment fields the engine and its message templates need. */
export async function loadOrderContext(supabase: SupabaseClient, orderId: string): Promise<FulfillmentOrderContext | null> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_number, status, total, shipping_name, shipping_phone, shipping_address, shipping_city, payment_method, customer_id, shopify_order_id, customers(id, full_name, phone)",
    )
    .eq("id", orderId)
    .maybeSingle<OrderRow>();
  if (error) throw new Error(error.message);
  if (!order) return null;

  const customer = Array.isArray(order.customers) ? (order.customers[0] ?? null) : order.customers;

  const { data: shipment } = await supabase
    .from("shipments")
    .select("courier, cn_number, status, tracking_url")
    .eq("order_id", orderId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<ShipmentRow>();

  return {
    order_id: order.id,
    order_number: order.order_number,
    status: order.status,
    total: order.total,
    shipping_name: order.shipping_name,
    shipping_phone: order.shipping_phone,
    shipping_address: order.shipping_address,
    shipping_city: order.shipping_city,
    payment_method: order.payment_method,
    customer_id: customer?.id ?? order.customer_id ?? null,
    customer_name: customer?.full_name ?? null,
    phone: order.shipping_phone ?? customer?.phone ?? null,
    shopify_order_id: order.shopify_order_id,
    cn_number: shipment?.cn_number ?? null,
    courier: shipment?.courier ?? null,
    tracking_url: shipment?.tracking_url ?? null,
    shipment_status: shipment?.status ?? null,
  };
}

/** Finds the existing fulfillment-state row for an order, if the workflow has already started for it. */
export async function getFulfillmentState(supabase: SupabaseClient, orderId: string): Promise<OrderFulfillmentState | null> {
  const { data, error } = await supabase
    .from("order_fulfillment_state")
    .select("*")
    .eq("order_id", orderId)
    .maybeSingle<OrderFulfillmentState>();
  if (error) throw new Error(error.message);
  return data;
}

/** Creates the fulfillment-state row for an order — the workflow's starting point. Idempotent via the `order_id` unique index. */
export async function createFulfillmentState(
  supabase: SupabaseClient,
  orderId: string,
  customerId: string | null,
  stage: FulfillmentStage,
  stageStatus: FulfillmentStageStatus,
): Promise<OrderFulfillmentState | null> {
  const { data, error } = await supabase
    .from("order_fulfillment_state")
    .insert({
      order_id: orderId,
      customer_id: customerId,
      stage,
      stage_status: stageStatus,
      awaiting_since: stageStatus === "awaiting_reply" ? new Date().toISOString() : null,
    })
    .select("*")
    .maybeSingle<OrderFulfillmentState>();
  // Unique violation on order_id means another delivery already started this
  // order's workflow (e.g. a redelivered Shopify orders/create webhook) — not
  // an error, just a no-op.
  if (error && error.code !== "23505") throw new Error(error.message);
  return data;
}

export interface FulfillmentStateUpdate {
  stage?: FulfillmentStage;
  stage_status?: FulfillmentStageStatus;
  frozen_from_status?: FulfillmentStageStatus | null;
  awaiting_since?: string | null;
  reminder_24h_sent_at?: string | null;
  reminder_48h_sent_at?: string | null;
  reconsideration_sent_at?: string | null;
  last_inbound_payload?: string | null;
  last_shipment_status?: string | null;
}

export async function updateFulfillmentState(
  supabase: SupabaseClient,
  id: string,
  update: FulfillmentStateUpdate,
): Promise<void> {
  const { error } = await supabase.from("order_fulfillment_state").update(update).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Appends one row to the append-only activity log. */
export async function logFulfillmentEvent(
  supabase: SupabaseClient,
  orderId: string,
  stage: FulfillmentStage,
  eventType: FulfillmentEventType,
  detail?: Record<string, unknown>,
): Promise<void> {
  const { error } = await supabase
    .from("order_fulfillment_events")
    .insert({ order_id: orderId, stage, event_type: eventType, detail: detail ?? null });
  if (error) throw new Error(error.message);
}

/** Rows the sweep needs to act on this pass — capped so one sweep can't run unbounded. */
const SWEEP_BATCH_LIMIT = 500;

export async function loadActiveFulfillmentStates(supabase: SupabaseClient): Promise<OrderFulfillmentState[]> {
  const { data, error } = await supabase
    .from("order_fulfillment_state")
    .select("*")
    // Mirrors the partial index predicate in the migration. `blocked` is
    // deliberately excluded so the sweep never auto-retries a
    // permanently-unbookable order or a row with a missing template.
    .in("stage_status", FULFILLMENT_SWEEPABLE_STATUSES as unknown as string[])
    // Order by `updated_at` ASC, NOT `awaiting_since`. Longest-untouched
    // rows come first — which means a freshly-frozen row (updated_at = now)
    // sinks to the back of the queue and never crowds out actionable rows.
    // Ordering by `awaiting_since` starved unprocessed rows whenever a burst
    // exceeded SWEEP_BATCH_LIMIT: the sweep loaded the same 500 frozen no-ops
    // pass after pass, since their stale `awaiting_since` still put them
    // first, while the 501st+ unhandled row was never reached.
    .order("updated_at", { ascending: true, nullsFirst: true })
    .limit(SWEEP_BATCH_LIMIT)
    .returns<OrderFulfillmentState[]>();
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Most recent open (awaiting a reply) row for a customer — how an inbound button reply gets correlated to an order. */
export async function findOpenFulfillmentStateForCustomer(
  supabase: SupabaseClient,
  customerId: string,
): Promise<OrderFulfillmentState | null> {
  const { data, error } = await supabase
    .from("order_fulfillment_state")
    .select("*")
    .eq("customer_id", customerId)
    .in("stage_status", ["awaiting_reply", "on_hold_reconsideration"])
    .order("awaiting_since", { ascending: false })
    .limit(1)
    .maybeSingle<OrderFulfillmentState>();
  if (error) throw new Error(error.message);
  return data;
}
