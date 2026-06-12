import {
  decryptCredentials,
  getEncryptionKeyFromEnv,
  normalizeTraxStatus,
  type ShipmentStatus,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

const TRAX_BASE_URL = "https://api.trax.com.pk/api/v1";

interface TraxCredentials {
  api_key: string;
}

export interface TraxBookingInput {
  consigneeName: string;
  consigneePhone: string;
  consigneeAddress: string;
  cityName: string;
  codAmount: number;
  weightGrams: number;
  pieces: number;
  orderRef: string;
}

export interface TraxBookingResult {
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
 * Minimal Trax API client (spec 5.5.3). Booking and tracking against
 * `api.trax.com.pk`. Auth is a single API key sent in the `Authorization`
 * header on every request.
 */
export class TraxClient {
  constructor(private readonly apiKey: string) {}

  private async request<T>(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<T> {
    const response = await fetch(`${TRAX_BASE_URL}${path}`, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const json = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || json === null) {
      throw new Error(`Trax API request to ${path} failed (${response.status}).`);
    }
    return json;
  }

  /** `POST /shipments` — books a COD shipment and returns the tracking number. */
  async bookShipment(input: TraxBookingInput): Promise<TraxBookingResult> {
    const result = await this.request<{
      success?: boolean;
      message?: string;
      trackingNumber?: string;
      labelUrl?: string;
    }>("/shipments", {
      method: "POST",
      body: {
        consignee_name: input.consigneeName,
        consignee_phone: input.consigneePhone,
        consignee_address: input.consigneeAddress,
        destination_city: input.cityName,
        cod_amount: input.codAmount,
        weight: Math.max(1, Math.round(input.weightGrams / 1000)),
        pieces: input.pieces,
        reference: input.orderRef,
      },
    });
    if (result.success === false) {
      throw new Error(result.message || "Trax booking failed.");
    }
    if (!result.trackingNumber) {
      throw new Error("Trax booking response did not include a tracking number.");
    }
    return { cnNumber: result.trackingNumber, labelUrl: result.labelUrl ?? null };
  }

  /** `GET /shipments/{cn}/track` — returns the normalized tracking history for a CN. */
  async track(cnNumber: string): Promise<TrackingUpdate[]> {
    const result = await this.request<{
      success?: boolean;
      message?: string;
      history?: { status?: string; description?: string; timestamp?: string }[];
    }>(`/shipments/${encodeURIComponent(cnNumber)}/track`, { method: "GET" });
    if (result.success === false) {
      throw new Error(result.message || "Trax tracking failed.");
    }

    const history = result.history ?? [];
    return history.map((entry) => {
      const raw = entry.status ?? "";
      const timestamp = entry.timestamp ? new Date(entry.timestamp).toISOString() : new Date().toISOString();
      return {
        status: normalizeTraxStatus(raw),
        statusRaw: raw,
        description: entry.description ?? raw,
        timestamp,
      };
    });
  }
}

/**
 * Loads and decrypts the connected Trax integration's credentials and builds
 * a {@link TraxClient}. Pass the service-role client — `credentials_encrypted`
 * is never exposed through the anon-key RLS surface. Returns `null` when Trax
 * isn't connected.
 */
export async function getConnectedTraxClient(supabase: SupabaseClient): Promise<TraxClient | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "trax")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as TraxCredentials;
  if (!credentials.api_key) {
    return null;
  }
  return new TraxClient(credentials.api_key);
}
