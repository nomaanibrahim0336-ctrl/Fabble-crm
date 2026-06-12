import {
  decryptCredentials,
  getEncryptionKeyFromEnv,
  normalizePostExStatus,
  type ShipmentStatus,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

const POSTEX_BASE_URL = "https://api.postex.pk/services/integration/api/order";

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

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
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
        customerPhone: input.consigneePhone,
        deliveryAddress: input.consigneeAddress,
        invoicePayment: input.codAmount,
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
          modifiedDatetime?: string;
        }[];
      };
    }>(`/v1/track-order/${encodeURIComponent(cnNumber)}`, { method: "GET" });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "PostEx tracking failed.");
    }

    const history = result.dist?.transactionStatusHistory ?? [];
    return history.map((entry) => {
      const raw = entry.transactionStatusMessage ?? "";
      const timestamp = entry.modifiedDatetime ? new Date(entry.modifiedDatetime).toISOString() : new Date().toISOString();
      return {
        status: normalizePostExStatus(raw),
        statusRaw: raw,
        description: raw,
        timestamp,
      };
    });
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

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as PostExCredentials;
  if (!credentials.token) {
    return null;
  }
  return new PostExClient(credentials.token, credentials.pickup_address_code);
}
