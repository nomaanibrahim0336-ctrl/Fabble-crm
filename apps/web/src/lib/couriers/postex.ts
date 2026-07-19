import {
  decryptCredentials,
  getEncryptionKeyFromEnv,
  normalizePostExOrderStatus,
  normalizePostExStatus,
  type ShipmentStatus,
  byteaToBuffer,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

const POSTEX_BASE_URL = "https://api.postex.pk/services/integration/api/order";

/**
 * PostEx's Order Creation API documents `customerPhone` as "Format:
 * 03xxxxxxxxx" — the local form, not the E.164 form our system normalizes
 * every phone number to internally (`+923xxxxxxxxx`). Converts back for
 * this one outbound call.
 */
function toPostExLocalPhone(e164Phone: string): string {
  return e164Phone.startsWith("+92") ? `0${e164Phone.slice(3)}` : e164Phone;
}

interface PostExCredentials {
  token: string;
  pickup_address_code?: string;
}

export interface PostExBookingInput {
  consigneeName: string;
  consigneePhone: string;
  consigneeAddress: string;
  cityName: string;
  codAmount: number;
  pieces: number;
  orderRef: string;
}

export interface PostExBookingResult {
  cnNumber: string;
  labelUrl: string | null;
}

export interface TrackingUpdate {
  status: ShipmentStatus;
  statusRaw: string;
  description: string;
  timestamp: string;
}

export interface PostExOrderStatus {
  trackingNumber: string;
  orderRefNumber: string;
  status: ShipmentStatus;
  statusRaw: string;
  /** `orderDeliveryDate`, when PostEx includes it — documented as optional. */
  deliveryDate: string | null;
}

/**
 * Minimal PostEx Merchant API client (spec 5.5.2). Booking and tracking
 * against `api.postex.pk`. Auth is a single API token sent in the `token`
 * header on every request.
 */
export class PostExClient {
  constructor(
    private readonly token: string,
    private readonly pickupAddressCode?: string,
  ) {}

  private async request<T>(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<T> {
    const response = await fetch(`${POSTEX_BASE_URL}${path}`, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        token: this.token,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const json = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || json === null) {
      throw new Error(`PostEx API request to ${path} failed (${response.status}).`);
    }
    return json;
  }

  /** `POST /v3/create-order` — books a COD order and returns the tracking number. */
  async bookShipment(input: PostExBookingInput): Promise<PostExBookingResult> {
    const result = await this.request<{
      statusCode: string;
      statusMessage?: string;
      dist?: { trackingNumber?: string };
    }>("/v3/create-order", {
      method: "POST",
      body: {
        cityName: input.cityName,
        customerName: input.consigneeName,
        customerPhone: toPostExLocalPhone(input.consigneePhone),
        deliveryAddress: input.consigneeAddress,
        invoicePayment: input.codAmount,
        // Mandatory per PostEx's docs (missing here previously) — number of
        // airway bills to split this order's items into; 1 = single package,
        // which is every case we book (multi-envelope splitting isn't a
        // feature this app exposes).
        invoiceDivision: 1,
        items: input.pieces,
        orderDetail: `Order ${input.orderRef}`,
        orderRefNumber: input.orderRef,
        orderType: "Normal",
        pickupAddressCode: this.pickupAddressCode,
      },
    });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "PostEx booking failed.");
    }
    const trackingNumber = result.dist?.trackingNumber;
    if (!trackingNumber) {
      throw new Error("PostEx booking response did not include a tracking number.");
    }
    return { cnNumber: trackingNumber, labelUrl: null };
  }

  /** `GET /v1/track-order/{cn}` — returns the normalized tracking history for a CN. */
  async track(cnNumber: string): Promise<TrackingUpdate[]> {
    const result = await this.request<{
      statusCode: string;
      statusMessage?: string;
      dist?: {
        transactionStatusHistory?: {
          transactionStatusMessage?: string;
          transactionStatusMessageCode?: string;
        }[];
      };
    }>(`/v1/track-order/${encodeURIComponent(cnNumber)}`, { method: "GET" });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "PostEx tracking failed.");
    }

    const history = result.dist?.transactionStatusHistory ?? [];
    return history.map((entry) => {
      const raw = entry.transactionStatusMessage ?? "";
      return {
        status: normalizePostExStatus(raw, entry.transactionStatusMessageCode),
        statusRaw: raw,
        description: raw,
        // PostEx's documented transactionStatusHistory shape only carries
        // transactionStatusMessage/transactionStatusMessageCode — no
        // per-event timestamp — so "now" is the best available approximation
        // for when this poll observed the status, not when it actually
        // changed. (The previous code read a `modifiedDatetime` field that
        // isn't part of the documented response and was always undefined,
        // silently falling back to this same "now" value on every entry.)
        timestamp: new Date().toISOString(),
      };
    });
  }

  /**
   * `GET /v1/get-all-order` — lists every order in a date range with its
   * current overall status, used to bulk-refresh many shipments in one call
   * instead of tracking each CN individually (mirrors Leopards'
   * `getLastStatusByDateRange`, used by the "Sync now" bulk action).
   * `orderStatusID: 0` means "all statuses" per the docs.
   */
  async listOrders(fromDate: string, toDate: string): Promise<PostExOrderStatus[]> {
    const result = await this.request<{
      statusCode: string;
      statusMessage?: string;
      dist?: {
        trackingResponse?: {
          trackingNumber?: string;
          orderRefNumber?: string;
          transactionStatus?: string;
          orderDeliveryDate?: string;
        };
        trackingNumber?: string;
      }[];
    }>("/v1/get-all-order", {
      method: "GET",
      body: { orderStatusID: 0, fromDate, toDate },
    });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "PostEx order list failed.");
    }

    const orders: PostExOrderStatus[] = [];
    for (const entry of result.dist ?? []) {
      const trackingNumber = entry.trackingResponse?.trackingNumber ?? entry.trackingNumber;
      if (!trackingNumber) continue;
      const rawStatus = entry.trackingResponse?.transactionStatus ?? "";
      orders.push({
        trackingNumber,
        orderRefNumber: entry.trackingResponse?.orderRefNumber ?? "",
        status: normalizePostExOrderStatus(rawStatus),
        statusRaw: rawStatus,
        deliveryDate: entry.trackingResponse?.orderDeliveryDate ?? null,
      });
    }
    return orders;
  }
}

/**
 * Loads and decrypts the connected PostEx integration's credentials and
 * builds a {@link PostExClient}. Pass the service-role client —
 * `credentials_encrypted` is never exposed through the anon-key RLS
 * surface. Returns `null` when PostEx isn't connected.
 */
export async function getConnectedPostExClient(supabase: SupabaseClient): Promise<PostExClient | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "postex")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = byteaToBuffer(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as PostExCredentials;
  if (!credentials.token) {
    return null;
  }
  return new PostExClient(credentials.token, credentials.pickup_address_code);
}
