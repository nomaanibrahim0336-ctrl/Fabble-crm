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
  in_transit: ["out_for_delivery", "failed_attempt", "returning"],
  out_for_delivery: ["delivered", "failed_attempt", "returning"],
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
