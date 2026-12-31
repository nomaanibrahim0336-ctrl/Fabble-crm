/**
 * Shipment/courier constants (spec 4.6 / 5.5 / 6.7).
 *
 * Mirrors the `check` constraint on `public.shipments.courier` in
 * `supabase/migrations/20250101000600_shipments.sql`. `SHIPMENT_STATUSES`
 * is the normalized status enum every courier adapter maps onto.
 */

export const COURIERS = ["leopards", "tcs", "postex", "trax", "mnp", "other"] as const;

export type Courier = (typeof COURIERS)[number];

/**
 * Public customer-facing tracking page URL for a courier + CN, or `null`
 * when that courier has no public tracking page we can deep-link into.
 * These are the couriers' standard public tracking-page URL formats — if a
 * courier ever changes its query-parameter name, it's a one-line change
 * here. Distinct from our internal `/api/shipments/:id/track` refresh (which
 * pulls status via the merchant API); this is the link a customer/agent
 * opens to see the shipment on the courier's own website.
 */
export function courierTrackingUrl(courier: Courier, cnNumber: string | null | undefined): string | null {
  const cn = (cnNumber ?? "").trim();
  if (!cn) return null;
  const encoded = encodeURIComponent(cn);
  switch (courier) {
    case "leopards":
      return `https://www.leopardscourier.com/tracking?tracking_number=${encoded}`;
    case "postex":
      return `https://postex.pk/tracking?trackingNumber=${encoded}`;
    case "tcs":
      return `https://www.tcsexpress.com/track/${encoded}`;
    case "trax":
      return `https://track.trax.pk/${encoded}`;
    default:
      return null;
  }
}

export const COURIER_LABELS: Record<Courier, string> = {
  leopards: "Leopards",
  tcs: "TCS",
  postex: "PostEx",
  trax: "Trax",
  mnp: "M&P",
  other: "Other",
};

export const SHIPMENT_STATUSES = [
  "booked",
  "picked",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "failed_attempt",
  "return_initiated",
  "returned",
  "lost",
  "cancelled",
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  booked: "Booked",
  picked: "Picked",
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  failed_attempt: "Failed Attempt",
  return_initiated: "Return Initiated",
  returned: "Returned",
  lost: "Lost",
  cancelled: "Cancelled",
};

/** Shipment statuses that should be excluded from the tracking-poll job (spec 5.5). */
export const SHIPMENT_TERMINAL_STATUSES: readonly ShipmentStatus[] = [
  "delivered",
  "returned",
  "lost",
  "cancelled",
];

/**
 * Maps Leopards Courier's raw `booked_packet_status` strings onto our
 * normalized enum (spec 5.5.1). Matching is case-insensitive; unmapped raw
 * statuses fall back to `in_transit` so they still surface for review.
 */
const LEOPARDS_STATUS_MAP: Record<string, ShipmentStatus> = {
  "booked": "booked",
  "shipment booked": "booked",
  "picked by courier": "picked",
  "picked": "picked",
  "shipment picked": "picked",
  "in transit": "in_transit",
  "departed from origin city": "in_transit",
  "arrived at destination city": "in_transit",
  "out for delivery": "out_for_delivery",
  "delivered": "delivered",
  "shipment delivered": "delivered",
  "returned": "returned",
  "return to shipper": "return_initiated",
  "returned to shipper": "returned",
  "delivered to vendor": "returned",
  "consignee not available": "failed_attempt",
  "delivery failed": "failed_attempt",
  "no response from consignee": "failed_attempt",
  "lost": "lost",
  "cancelled": "cancelled",
  "canceled": "cancelled",
  "shipment cancelled": "cancelled",
  "packet cancelled": "cancelled",
};

export function normalizeLeopardsStatus(rawStatus: string): ShipmentStatus {
  return resolveLeopardsStatus(rawStatus) ?? "in_transit";
}

/**
 * Maps Leopards' Push API short status codes (per their "Shipment Journey"
 * table, LCS Push API Documentation v1.0) onto our normalized enum.
 * Distinct from {@link LEOPARDS_STATUS_MAP}, which matches the full
 * descriptive strings used by the polling endpoints. Matching is
 * case-insensitive; unmapped codes fall back to `in_transit` so they still
 * surface for review.
 */
const LEOPARDS_PUSH_STATUS_MAP: Record<string, ShipmentStatus> = {
  rc: "booked",
  sp: "picked",
  dp: "in_transit",
  ar: "in_transit",
  ac: "out_for_delivery",
  dv: "delivered", // "Delivered" (terminal) — the actual customer delivery.
  pn1: "failed_attempt",
  pn2: "failed_attempt",
  ro: "return_initiated",
  rn1: "return_initiated",
  rn2: "return_initiated",
  nr: "return_initiated",
  rw: "returned",
  dw: "returned",
  rs: "returned",
  // "Delivered to Vendor" (terminal) — despite the name, this is a RETURN
  // completion (the parcel delivered back to us, the vendor/shipper), a
  // distinct terminal status from "dv" (delivered to the customer). Was
  // previously mapped to "delivered", which would misrecord a returned
  // parcel as a successful customer delivery (wrong delivered_at timestamp,
  // wrong order status transition, inflated delivery-rate metrics).
  dr: "returned",
};

export function normalizeLeopardsPushStatus(rawStatus: string): ShipmentStatus {
  return resolveLeopardsStatus(rawStatus) ?? "in_transit";
}

/** Both API endpoints can return a short code or a descriptive status. */
export function resolveLeopardsStatus(rawStatus: string): ShipmentStatus | null {
  const key = rawStatus.trim().toLowerCase();
  if (Object.hasOwn(LEOPARDS_STATUS_MAP, key)) return LEOPARDS_STATUS_MAP[key]!;
  if (Object.hasOwn(LEOPARDS_PUSH_STATUS_MAP, key)) return LEOPARDS_PUSH_STATUS_MAP[key]!;
  return null;
}

/**
 * Maps PostEx's `transactionStatusHistory[].transactionStatusMessageCode`
 * onto our normalized enum (PostEx Merchant API Integration Guide v4.1.9
 * §3.8.3 — the documented code table). Codes are the reliable match key:
 * they're a small fixed set, unlike the free-text message, which templates
 * for some codes (e.g. 0013 is "Attempt Made: <reason>", never a fixed
 * string). "Package on Root" (0004) is PostEx's own wording for in-transit.
 */
const POSTEX_STATUS_CODE_MAP: Record<string, ShipmentStatus> = {
  "0001": "booked", // At Merchant's Warehouse
  "0002": "returned",
  "0003": "in_transit", // At PostEx Warehouse
  "0004": "in_transit", // Package on Root
  "0005": "delivered",
  "0006": "returned",
  "0007": "returned",
  "0008": "failed_attempt", // Delivery Under Review
  "0013": "failed_attempt", // Attempt Made: <reason>
};

/**
 * Fallback map on the free-text message, keyed by the exact strings PostEx
 * documents for the fixed (non-templated) codes above. Only used when no
 * code is available — prefer passing `messageCode` to
 * {@link normalizePostExStatus} whenever the API response includes one.
 */
const POSTEX_STATUS_MAP: Record<string, ShipmentStatus> = {
  "at merchant's warehouse": "booked",
  "at postex warehouse": "in_transit",
  "package on root": "in_transit",
  "delivered": "delivered",
  "returned": "returned",
  "delivery under review": "failed_attempt",
  "un-assigned by me": "cancelled",
  "unassigned by me": "cancelled",
  "cancelled": "cancelled",
  "canceled": "cancelled",
};

/**
 * Normalizes a PostEx tracking event. Prefers `messageCode` (stable,
 * documented, unambiguous); falls back to matching the free-text message.
 * Unmapped codes/messages fall back to `in_transit` so they still surface
 * for review.
 */
export function normalizePostExStatus(rawStatus: string, messageCode?: string): ShipmentStatus {
  return resolvePostExStatus(rawStatus, messageCode) ?? "in_transit";
}

/** Returns null when the courier response cannot be mapped with confidence. */
export function resolvePostExStatus(rawStatus: string, messageCode?: string): ShipmentStatus | null {
  if (messageCode) {
    const code = messageCode.trim();
    const byCode = Object.hasOwn(POSTEX_STATUS_CODE_MAP, code) ? POSTEX_STATUS_CODE_MAP[code] : null;
    if (byCode) return byCode;
  }
  const key = rawStatus.trim().toLowerCase();
  if (key === "attempt made" || key.startsWith("attempt made:")) return "failed_attempt";
  if (Object.hasOwn(POSTEX_STATUS_MAP, key)) return POSTEX_STATUS_MAP[key]!;
  if (Object.hasOwn(POSTEX_ORDER_STATUS_MAP, key)) return POSTEX_ORDER_STATUS_MAP[key]!;
  return null;
}

/**
 * Maps PostEx's `transactionStatus` field onto our normalized enum — a
 * SEPARATE vocabulary from the tracking-history codes above (PostEx Merchant
 * API Integration Guide v4.1.9 §3.15's "Order Status API" enum). This is the
 * *overall* order status returned by the List/Track/Order-status APIs, not a
 * per-event message. Matching is case-insensitive; unmapped values fall back
 * to `in_transit` so they still surface for review.
 */
const POSTEX_ORDER_STATUS_MAP: Record<string, ShipmentStatus> = {
  "unbooked": "booked",
  "booked": "booked",
  "postex warehouse": "in_transit",
  "picked by postex": "picked",
  "en-route to postex warehouse": "picked",
  "out for delivery": "out_for_delivery",
  "delivered": "delivered",
  "returned": "returned",
  "out for return": "return_initiated",
  "attempted": "failed_attempt",
  "delivery under review": "failed_attempt",
  "un-assigned by me": "cancelled",
  "unassigned by me": "cancelled",
  "cancelled": "cancelled",
  "canceled": "cancelled",
  "expired": "cancelled",
};

export function normalizePostExOrderStatus(rawStatus: string): ShipmentStatus {
  return resolvePostExStatus(rawStatus) ?? "in_transit";
}

/**
 * Maps TCS's raw consignment status strings onto our normalized enum (spec
 * 5.5.3). Matching is case-insensitive; unmapped raw statuses fall back to
 * `in_transit` so they still surface for review.
 */
const TCS_STATUS_MAP: Record<string, ShipmentStatus> = {
  "booked": "booked",
  "shipment booked": "booked",
  "pickup scheduled": "booked",
  "picked": "picked",
  "shipment picked": "picked",
  "picked by courier": "picked",
  "in transit": "in_transit",
  "in-transit": "in_transit",
  "shipment in transit": "in_transit",
  "arrived at hub": "in_transit",
  "out for delivery": "out_for_delivery",
  "delivered": "delivered",
  "shipment delivered": "delivered",
  "returned": "returned",
  "return to shipper": "return_initiated",
  "returned to shipper": "returned",
  "delivery failed": "failed_attempt",
  "consignee not available": "failed_attempt",
  "no response from consignee": "failed_attempt",
  "lost": "lost",
};

export function normalizeTCSStatus(rawStatus: string): ShipmentStatus {
  return TCS_STATUS_MAP[rawStatus.trim().toLowerCase()] ?? "in_transit";
}

/**
 * Maps Trax's raw consignment status strings onto our normalized enum (spec
 * 5.5.3). Matching is case-insensitive; unmapped raw statuses fall back to
 * `in_transit` so they still surface for review.
 */
const TRAX_STATUS_MAP: Record<string, ShipmentStatus> = {
  "booked": "booked",
  "shipment created": "booked",
  "picked": "picked",
  "picked up": "picked",
  "in transit": "in_transit",
  "in-transit": "in_transit",
  "out for delivery": "out_for_delivery",
  "delivered": "delivered",
  "returned": "returned",
  "return to shipper": "return_initiated",
  "returned to shipper": "returned",
  "delivery failed": "failed_attempt",
  "consignee unavailable": "failed_attempt",
  "lost": "lost",
};

export function normalizeTraxStatus(rawStatus: string): ShipmentStatus {
  return TRAX_STATUS_MAP[rawStatus.trim().toLowerCase()] ?? "in_transit";
}

// ---------------------------------------------------------------------------
// Booking-input bounds.
//
// These live here, shared, because the two routes that accept them had
// already diverged: /api/shipments validated `pieces` as a positive integer
// while /api/orders/:id/book-courier accepted any positive number, so
// `{"pieces": 2.7}` or `{"pieces": 1e9}` reached a courier through one path
// and not the other. Every value below is handed to a courier API and turns
// into a physical, non-cancellable consignment, so "finite and non-negative"
// is not a sufficient bound on its own.
// ---------------------------------------------------------------------------

/** Cap on a single parcel's cash-on-delivery amount (PKR). Above this is a data-entry error, not a real D2C order. */
export const MAX_COD_AMOUNT = 1_000_000;

/** Cap on a single parcel's billed weight (50kg) — beyond any courier's per-parcel limit. */
export const MAX_WEIGHT_GRAMS = 50_000;

/** Cap on pieces in one consignment. */
export const MAX_PIECES = 100;

/** Validates a courier-booking `pieces` value, returning an error string or null. */
export function validatePieces(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return "'pieces' must be a positive whole number.";
  }
  if (value > MAX_PIECES) return `'pieces' cannot exceed ${MAX_PIECES}.`;
  return null;
}

/** Validates a courier-booking `cod_amount`, returning an error string or null. */
export function validateCodAmount(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return "'cod_amount' must be a non-negative number.";
  }
  if (value > MAX_COD_AMOUNT) return `'cod_amount' cannot exceed ${MAX_COD_AMOUNT}.`;
  return null;
}

/** Validates a courier-booking `weight_grams`, returning an error string or null. */
export function validateWeightGrams(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "'weight_grams' must be a positive number.";
  }
  if (value > MAX_WEIGHT_GRAMS) return `'weight_grams' cannot exceed ${MAX_WEIGHT_GRAMS}.`;
  return null;
}
