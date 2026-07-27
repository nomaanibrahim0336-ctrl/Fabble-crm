/**
 * Order status machine, payment, and channel constants (spec 4.5 / 6.2).
 *
 * Mirrors the `check` constraints on `public.orders` in
 * `supabase/migrations/20250101000500_orders.sql`. Status transitions are
 * guarded in the API layer; inventory commits on `confirmed`, deducts on
 * `booked`, restocks on `returned`/`cancelled`.
 */

export const ORDER_STATUSES = [
  "new",
  "confirming",
  "confirmed",
  "packed",
  "booked",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "failed_attempt",
  "returning",
  "returned",
  "cancelled",
  "refunded",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  new: "New",
  confirming: "Confirming",
  confirmed: "Confirmed",
  packed: "Packed",
  booked: "Booked",
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  failed_attempt: "Failed Attempt",
  returning: "Returning",
  returned: "Returned",
  cancelled: "Cancelled",
  refunded: "Refunded",
};

/** Legal forward transitions for each status (spec 6.2 status transition guard). */
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ["confirming", "confirmed", "cancelled"],
  confirming: ["confirmed", "cancelled"],
  confirmed: ["packed", "cancelled"],
  packed: ["booked", "cancelled"],
  booked: ["in_transit", "cancelled"],
  in_transit: ["out_for_delivery", "failed_attempt", "returning", "cancelled"],
  out_for_delivery: ["delivered", "failed_attempt", "returning", "cancelled"],
  failed_attempt: ["out_for_delivery", "returning", "cancelled"],
  returning: ["returned"],
  returned: ["refunded"],
  delivered: ["refunded"],
  cancelled: [],
  refunded: [],
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}

export const PAYMENT_METHODS = ["cod", "bank_transfer", "card", "easypaisa", "jazzcash"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cod: "Cash on Delivery",
  bank_transfer: "Bank Transfer",
  card: "Card",
  easypaisa: "Easypaisa",
  jazzcash: "JazzCash",
};

export const ORDER_CHANNELS = ["shopify", "instagram_dm", "whatsapp", "facebook", "manual"] as const;
export type OrderChannel = (typeof ORDER_CHANNELS)[number];

export const ORDER_CHANNEL_LABELS: Record<OrderChannel, string> = {
  shopify: "Shopify",
  instagram_dm: "Instagram DM",
  whatsapp: "WhatsApp",
  facebook: "Facebook",
  manual: "Manual",
};

/**
 * Statuses for which cancelling should release committed inventory
 * (committed on `confirmed`, never released again until cancel/return —
 * booking a courier does not touch inventory). Must cover every status
 * `ORDER_STATUS_TRANSITIONS` allows a direct `cancelled` transition from,
 * or a cancel from that status silently leaks the committed hold forever:
 * `booked: [...,"cancelled"]` and `failed_attempt: [...,"cancelled"]` are
 * both legal per the transition map above, in addition to `confirmed`/`packed`.
 */
export const INVENTORY_COMMITTED_STATUSES: OrderStatus[] = ["confirmed", "packed", "booked", "failed_attempt"];

/* ------------------------------------------------------------------ *
 * Order money math — single source of truth.
 *
 * The `subtotal + shipping_fee - discount` formula previously existed as
 * three hand-written copies (orders POST, and twice inside the order
 * PATCH handler). Any change to it — tax, new rounding, a fee — had to be
 * replicated correctly in all three or totals would silently diverge on
 * one code path only. These helpers are the only place it now lives.
 * ------------------------------------------------------------------ */

/** Rounds to 2 decimal places, matching the `numeric(12,2)` money columns. */
export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface OrderTotalsInput {
  /** Line items to sum, or a pre-computed subtotal. */
  lineTotals: number[];
  shippingFee: number;
  discount: number;
}

export interface OrderTotals {
  subtotal: number;
  shippingFee: number;
  discount: number;
  total: number;
}

/**
 * Computes an order's subtotal and grand total from its line totals.
 *
 * Callers MUST validate the discount with `validateDiscount` first — this
 * function deliberately does not clamp, so an out-of-range discount
 * surfaces as a validation error at the API boundary rather than being
 * silently swallowed into a wrong-but-plausible total.
 */
export function computeOrderTotals({ lineTotals, shippingFee, discount }: OrderTotalsInput): OrderTotals {
  const subtotal = roundMoney(lineTotals.reduce((sum, value) => sum + value, 0));
  return {
    subtotal,
    shippingFee: roundMoney(shippingFee),
    discount: roundMoney(discount),
    total: roundMoney(subtotal + shippingFee - discount),
  };
}

/**
 * The maximum discount an order may carry: it may wipe out the goods and
 * the shipping fee, but never take the order below zero. A total below
 * zero is not a display bug — it flows into `codCollectAmount` and is
 * submitted to the courier as the amount the rider must collect, so a
 * negative value is a real-money defect.
 */
export function maxDiscountFor(subtotal: number, shippingFee: number): number {
  return roundMoney(subtotal + shippingFee);
}

/**
 * Validates a discount against the order value it applies to. Returns null
 * when valid, or a human-readable reason for a 400 response.
 */
export function validateDiscount(discount: number, subtotal: number, shippingFee: number): string | null {
  if (!Number.isFinite(discount) || discount < 0) {
    return "'discount' must be a non-negative finite number.";
  }
  const max = maxDiscountFor(subtotal, shippingFee);
  if (roundMoney(discount) > max) {
    return `'discount' (${roundMoney(discount)}) cannot exceed the order value of ${max}.`;
  }
  return null;
}

/**
 * The amount a courier's rider must collect on delivery: the order total
 * for a COD order, 0 for anything already paid (bank transfer / card /
 * easypaisa / jazzcash) so the rider doesn't collect twice.
 *
 * Clamped at 0 as defence in depth. `validateDiscount` should already have
 * rejected any input that could produce a negative total, but this is the
 * last gate before a number leaves for an external financial API — a
 * negative collect-amount must never reach a courier even if a future
 * caller forgets to validate, or legacy rows predate that validation.
 */
export function codCollectAmount(order: { total: number | string | null; payment_method: string | null }): number {
  if (order.payment_method !== "cod") return 0;
  return Math.max(0, roundMoney(Number(order.total ?? 0)));
}
