import { maskPhone, normalizePhone } from "@fabble/shared";

/** Structured, phone-free logging (spec 9.5). */
export function log(
  level: "info" | "warn" | "error",
  message: string,
  fields: Record<string, unknown> = {},
): void {
  const line = JSON.stringify({ at: "worker.shopify", level, message, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parses a Shopify money/quantity string into a number, or null. */
export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

export function toIdString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

/** Re-export for handlers that only need to mask a phone for logging. */
export { maskPhone, normalizePhone };

/**
 * Best-effort identity phone for a Shopify order/customer payload: shipping
 * address phone wins (it's the delivery contact), then the customer record,
 * then billing address.
 */
export function pickOrderPhone(order: ShopifyOrderPayload): string | null {
  return (
    order.shipping_address?.phone ??
    order.customer?.phone ??
    order.billing_address?.phone ??
    null
  );
}

export function pickCustomerPhone(customer: ShopifyCustomerPayload): string | null {
  return customer.phone ?? customer.default_address?.phone ?? null;
}

export function fullName(first?: string | null, last?: string | null): string | null {
  const parts = [first, last].filter((p): p is string => !!p && p.trim() !== "");
  return parts.length > 0 ? parts.join(" ").trim() : null;
}

export function joinAddress(
  address1?: string | null,
  address2?: string | null,
): string | null {
  const parts = [address1, address2].filter((p): p is string => !!p && p.trim() !== "");
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * Maps Shopify's `financial_status` to our `payment_status` enum
 * ('pending' | 'paid' | 'cod_collected' | 'refunded').
 */
export function mapPaymentStatus(financialStatus?: string | null): string {
  switch (financialStatus) {
    case "paid":
    case "partially_paid":
      return "paid";
    case "refunded":
    case "partially_refunded":
      return "refunded";
    default:
      return "pending";
  }
}

/**
 * Best-effort `payment_method` mapping
 * ('cod' | 'bank_transfer' | 'card' | 'easypaisa' | 'jazzcash' | null).
 * Shopify doesn't have a dedicated COD field on REST orders — gateway names
 * are the only signal.
 */
export function mapPaymentMethod(
  gateway?: string | null,
  gatewayNames?: string[] | null,
): string | null {
  const names = [gateway, ...(gatewayNames ?? [])]
    .filter((n): n is string => !!n)
    .map((n) => n.toLowerCase());

  for (const name of names) {
    if (name.includes("cash on delivery") || name.includes("cod")) return "cod";
    if (name.includes("jazzcash")) return "jazzcash";
    if (name.includes("easypaisa")) return "easypaisa";
    if (name.includes("bank")) return "bank_transfer";
  }
  if (names.length > 0) return "card";
  return null;
}

/**
 * Sums shipping_lines prices into a single shipping_fee, and extracts a
 * lightweight attribution object from note_attributes + landing_site
 * (spec 4.5 `attribution jsonb`, powers True ROAS in a later phase).
 */
export function parseAttribution(order: ShopifyOrderPayload): Record<string, unknown> | null {
  const attrs: Record<string, string> = {};
  for (const attr of order.note_attributes ?? []) {
    if (attr?.name && attr?.value) attrs[attr.name] = String(attr.value);
  }

  let utmSource = attrs["utm_source"] ?? null;
  let utmCampaign = attrs["utm_campaign"] ?? null;

  const landingSite = order.landing_site;
  if (landingSite && (!utmSource || !utmCampaign)) {
    try {
      const params = new URL(landingSite, "https://placeholder.invalid").searchParams;
      utmSource = utmSource ?? params.get("utm_source");
      utmCampaign = utmCampaign ?? params.get("utm_campaign");
    } catch {
      // landing_site wasn't a parseable URL — ignore.
    }
  }

  const adId = attrs["ad_id"] ?? null;
  const fbCampaignId = attrs["fb_campaign_id"] ?? attrs["fbc"] ?? null;

  if (!utmSource && !utmCampaign && !adId && !fbCampaignId) return null;

  return {
    utm_source: utmSource,
    utm_campaign: utmCampaign,
    ad_id: adId,
    fb_campaign_id: fbCampaignId,
  };
}

export function sumShippingFee(order: ShopifyOrderPayload): number | null {
  if (!order.shipping_lines || order.shipping_lines.length === 0) return null;
  let total = 0;
  for (const line of order.shipping_lines) {
    total += toNumber(line.price) ?? 0;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Minimal structural types for the Shopify payloads this module touches.
// Shopify's payloads have hundreds of fields; we only type what we read.
// ---------------------------------------------------------------------------

export interface ShopifyAddress {
  name?: string | null;
  phone?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  province?: string | null;
  country?: string | null;
  zip?: string | null;
}

export interface ShopifyLineItem {
  id?: number | string;
  variant_id?: number | string | null;
  title?: string | null;
  sku?: string | null;
  quantity?: number | null;
  price?: string | number | null;
}

export interface ShopifyShippingLine {
  price?: string | number | null;
}

export interface ShopifyNoteAttribute {
  name?: string | null;
  value?: string | null;
}

export interface ShopifyCustomerPayload {
  id?: number | string;
  email?: string | null;
  phone?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  default_address?: ShopifyAddress | null;
}

export interface ShopifyOrderPayload {
  id: number | string;
  name?: string | null;
  customer?: ShopifyCustomerPayload | null;
  shipping_address?: ShopifyAddress | null;
  billing_address?: ShopifyAddress | null;
  line_items?: ShopifyLineItem[] | null;
  shipping_lines?: ShopifyShippingLine[] | null;
  subtotal_price?: string | number | null;
  total_price?: string | number | null;
  total_discounts?: string | number | null;
  financial_status?: string | null;
  gateway?: string | null;
  payment_gateway_names?: string[] | null;
  note_attributes?: ShopifyNoteAttribute[] | null;
  landing_site?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
}

export interface ShopifyVariantPayload {
  id?: number | string;
  sku?: string | null;
  option1?: string | null;
  option2?: string | null;
  price?: string | number | null;
  barcode?: string | null;
  inventory_item_id?: number | string | null;
}

export interface ShopifyProductPayload {
  id: number | string;
  title?: string | null;
  status?: string | null;
  product_type?: string | null;
  vendor?: string | null;
  image?: { src?: string | null } | null;
  variants?: ShopifyVariantPayload[] | null;
}

export interface ShopifyInventoryLevelPayload {
  inventory_item_id: number | string;
  location_id: number | string;
  available?: number | null;
}

export interface ShopifyFulfillmentPayload {
  order_id?: number | string | null;
  status?: string | null;
  tracking_number?: string | null;
  tracking_company?: string | null;
}

export interface ShopifyCheckoutPayload {
  id: number | string;
  cart_token?: string | null;
  email?: string | null;
  phone?: string | null;
  customer?: ShopifyCustomerPayload | null;
  shipping_address?: ShopifyAddress | null;
  line_items?: ShopifyLineItem[] | null;
  total_price?: string | number | null;
  currency?: string | null;
  abandoned_checkout_url?: string | null;
  note_attributes?: ShopifyNoteAttribute[] | null;
  landing_site?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
}
