/**
 * Shipment/courier constants (spec 4.6 / 5.5 / 6.7).
 *
 * Mirrors the `check` constraint on `public.shipments.courier` in
 * `supabase/migrations/20250101000600_shipments.sql`. `SHIPMENT_STATUSES`
 * is the normalized status enum every courier adapter maps onto.
 */

export const COURIERS = ["leopards", "tcs", "postex", "trax", "mnp", "other"] as const;

export type Courier = (typeof COURIERS)[number];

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

/** Days in transit before a shipment shows up on the Exceptions tab (spec 6.7). */
export const SHIPMENT_EXCEPTION_DAYS_IN_TRANSIT = 5;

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
  "consignee not available": "failed_attempt",
  "delivery failed": "failed_attempt",
  "no response from consignee": "failed_attempt",
  "lost": "lost",
};

export function normalizeLeopardsStatus(rawStatus: string): ShipmentStatus {
  return LEOPARDS_STATUS_MAP[rawStatus.trim().toLowerCase()] ?? "in_transit";
}

/**
 * Maps Leopards' Push API short status codes (per their "Shipment Journey"
 * table) onto our normalized enum. Distinct from {@link LEOPARDS_STATUS_MAP},
 * which matches the full descriptive strings used by the polling endpoints.
 * Matching is case-insensitive; unmapped codes fall back to `in_transit` so
 * they still surface for review.
 */
const LEOPARDS_PUSH_STATUS_MAP: Record<string, ShipmentStatus> = {
  rc: "booked",
  sp: "picked",
  dp: "in_transit",
  ar: "in_transit",
  ac: "out_for_delivery",
  dv: "delivered",
  pn1: "failed_attempt",
  pn2: "failed_attempt",
  ro: "return_initiated",
  rn1: "return_initiated",
  rn2: "return_initiated",
  nr: "return_initiated",
  rw: "returned",
  dw: "returned",
  rs: "returned",
  dr: "delivered",
};

export function normalizeLeopardsPushStatus(rawStatus: string): ShipmentStatus {
  return LEOPARDS_PUSH_STATUS_MAP[rawStatus.trim().toLowerCase()] ?? "in_transit";
}

/**
 * Maps PostEx's raw `transactionStatusMessage` strings onto our normalized
 * enum (spec 5.5.2). Matching is case-insensitive; unmapped raw statuses
 * fall back to `in_transit` so they still surface for review.
 */
const POSTEX_STATUS_MAP: Record<string, ShipmentStatus> = {
  "order created": "booked",
  "order booked": "booked",
  "picked by postex": "picked",
  "picked": "picked",
  "in-transit": "in_transit",
  "in transit": "in_transit",
  "arrived at destination hub": "in_transit",
  "out for delivery": "out_for_delivery",
  "delivered": "delivered",
  "order delivered": "delivered",
  "returned": "returned",
  "return to shipper": "return_initiated",
  "unattempted return - in-transit to initiating hub": "return_initiated",
  "returned to shipper": "returned",
  "delivery under review": "failed_attempt",
  "unattempted delivery": "failed_attempt",
  "consignee unavailable": "failed_attempt",
  "lost": "lost",
};

export function normalizePostExStatus(rawStatus: string): ShipmentStatus {
  return POSTEX_STATUS_MAP[rawStatus.trim().toLowerCase()] ?? "in_transit";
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
