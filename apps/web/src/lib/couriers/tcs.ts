import {
  decryptCredentials,
  getEncryptionKeyFromEnv,
  normalizeTCSStatus,
  type ShipmentStatus,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

const TCS_AUTH_URL = "https://apicodphase1.tcscourier.com/auth/v1/token";
const TCS_BASE_URL = "https://apicodphase1.tcscourier.com/ecom/v1";

interface TCSCredentials {
  client_id: string;
  client_secret: string;
}

export interface TCSBookingInput {
  consigneeName: string;
  consigneePhone: string;
  consigneeAddress: string;
  cityName: string;
  codAmount: number;
  weightGrams: number;
  pieces: number;
  orderRef: string;
}

export interface TCSBookingResult {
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
 * Minimal TCS Ecom API client (spec 5.5.3). Booking and tracking against
 * `apicodphase1.tcscourier.com`. Auth is OAuth2 client-credentials — an
 * access token is fetched lazily and reused until it expires.
 */
export class TCSClient {
  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
  ) {}

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.accessTokenExpiresAt) {
      return this.accessToken;
    }

    const response = await fetch(TCS_AUTH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });
    const json = (await response.json().catch(() => null)) as {
      access_token?: string;
      expires_in?: number;
    } | null;
    if (!response.ok || !json?.access_token) {
      throw new Error("TCS authentication failed.");
    }

    this.accessToken = json.access_token;
    this.accessTokenExpiresAt = Date.now() + (json.expires_in ?? 3600) * 1000 - 60_000;
    return this.accessToken;
  }

  private async request<T>(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<T> {
    const token = await this.getAccessToken();
    const response = await fetch(`${TCS_BASE_URL}${path}`, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const json = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || json === null) {
      throw new Error(`TCS API request to ${path} failed (${response.status}).`);
    }
    return json;
  }

  /** `POST /cnote` — books a COD consignment and returns the tracking number. */
  async bookShipment(input: TCSBookingInput): Promise<TCSBookingResult> {
    const result = await this.request<{
      status?: string;
      message?: string;
      consignmentNumber?: string;
      slipUrl?: string;
    }>("/cnote", {
      method: "POST",
      body: {
        consigneeName: input.consigneeName,
        consigneePhone: input.consigneePhone,
        consigneeAddress: input.consigneeAddress,
        destinationCity: input.cityName,
        codAmount: input.codAmount,
        weight: Math.max(1, Math.round(input.weightGrams / 1000)),
        pieces: input.pieces,
        reference: input.orderRef,
      },
    });
    if (result.status && result.status.toLowerCase() !== "success") {
      throw new Error(result.message || "TCS booking failed.");
    }
    if (!result.consignmentNumber) {
      throw new Error("TCS booking response did not include a consignment number.");
    }
    return { cnNumber: result.consignmentNumber, labelUrl: result.slipUrl ?? null };
  }

  /** `GET /cnote/{cn}/tracking` — returns the normalized tracking history for a CN. */
  async track(cnNumber: string): Promise<TrackingUpdate[]> {
    const result = await this.request<{
      status?: string;
      message?: string;
      history?: { status?: string; description?: string; dateTime?: string }[];
    }>(`/cnote/${encodeURIComponent(cnNumber)}/tracking`, { method: "GET" });
    if (result.status && result.status.toLowerCase() !== "success") {
      throw new Error(result.message || "TCS tracking failed.");
    }

    const history = result.history ?? [];
    return history.map((entry) => {
      const raw = entry.status ?? "";
      const timestamp = entry.dateTime ? new Date(entry.dateTime).toISOString() : new Date().toISOString();
      return {
        status: normalizeTCSStatus(raw),
        statusRaw: raw,
        description: entry.description ?? raw,
        timestamp,
      };
    });
  }
}

/**
 * Loads and decrypts the connected TCS integration's credentials and builds
 * a {@link TCSClient}. Pass the service-role client — `credentials_encrypted`
 * is never exposed through the anon-key RLS surface. Returns `null` when TCS
 * isn't connected.
 */
export async function getConnectedTCSClient(supabase: SupabaseClient): Promise<TCSClient | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "tcs")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as TCSCredentials;
  if (!credentials.client_id || !credentials.client_secret) {
    return null;
  }
  return new TCSClient(credentials.client_id, credentials.client_secret);
}
