import {
  decryptCredentials,
  getEncryptionKeyFromEnv,
  normalizeLeopardsStatus,
  type ShipmentStatus,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

const LEOPARDS_BASE_URL = "https://merchantapi.leopardscourier.com/api";

interface LeopardsCredentials {
  api_key: string;
  api_password: string;
}

export interface LeopardsCity {
  id: string;
  name: string;
}

export interface LeopardsBookingInput {
  consigneeName: string;
  consigneePhone: string;
  consigneeAddress: string;
  destinationCityId: string;
  codAmount: number;
  weightGrams: number;
  pieces: number;
  orderRef: string;
}

export interface LeopardsBookingResult {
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
 * Minimal Leopards Courier API client (spec 5.5.1). Booking, tracking and
 * city lookup against `merchantapi.leopardscourier.com`. All endpoints are
 * `POST .../format/json/` with the API key/password in the form body.
 */
export class LeopardsClient {
  constructor(
    private readonly apiKey: string,
    private readonly apiPassword: string,
  ) {}

  private async post<T>(path: string, params: Record<string, string>): Promise<T> {
    const body = new URLSearchParams({
      api_key: this.apiKey,
      api_password: this.apiPassword,
      ...params,
    });
    const response = await fetch(`${LEOPARDS_BASE_URL}/${path}/format/json/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const json = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || json === null) {
      throw new Error(`Leopards API request to ${path} failed (${response.status}).`);
    }
    return json;
  }

  /** `getAllCities/format/json/` — used to map our free-text city to a Leopards city ID. */
  async getCities(): Promise<LeopardsCity[]> {
    const result = await this.post<{
      status: number;
      error?: string;
      city_list?: { city_id: string; city_name: string }[];
    }>("getAllCities", {});
    if (!result.status) {
      throw new Error(result.error || "Failed to load Leopards city list.");
    }
    return (result.city_list ?? []).map((c) => ({ id: c.city_id, name: c.city_name }));
  }

  /** Best-effort fuzzy match of a free-text city name against the Leopards city list. */
  async findCityId(cityName: string): Promise<string | null> {
    const cities = await this.getCities();
    const target = cityName.trim().toLowerCase();
    const exact = cities.find((c) => c.name.trim().toLowerCase() === target);
    if (exact) return exact.id;
    const partial = cities.find(
      (c) => c.name.trim().toLowerCase().includes(target) || target.includes(c.name.trim().toLowerCase()),
    );
    return partial?.id ?? null;
  }

  /** `bookPacket/format/json/` — books a COD packet and returns the consignment number. */
  async bookShipment(input: LeopardsBookingInput): Promise<LeopardsBookingResult> {
    const result = await this.post<{
      status: number;
      error?: string;
      packet_list?: { track_number?: string; slip_link?: string }[];
    }>("bookPacket", {
      booked_packet_weight: String(Math.max(1, Math.round(input.weightGrams / 1000))),
      booked_packet_no_piece: String(input.pieces),
      booked_packet_collect_amount: input.codAmount.toFixed(2),
      booked_packet_order_id: input.orderRef,
      order_id: input.orderRef,
      consignee_name: input.consigneeName,
      consignee_address: input.consigneeAddress,
      consignee_phone: input.consigneePhone,
      origin_city: "1",
      destination_city: input.destinationCityId,
      shipment_type: "1",
    });
    if (!result.status) {
      throw new Error(result.error || "Leopards booking failed.");
    }
    const packet = result.packet_list?.[0];
    if (!packet?.track_number) {
      throw new Error("Leopards booking response did not include a tracking number.");
    }
    return { cnNumber: packet.track_number, labelUrl: packet.slip_link ?? null };
  }

  /** `trackBookedPacket/format/json/` — returns the normalized tracking history for a CN. */
  async track(cnNumber: string): Promise<TrackingUpdate[]> {
    const result = await this.post<{
      status: number;
      error?: string;
      packet_list?: {
        track_number: string;
        booked_packet_status?: string;
        history?: { status?: string; remarks?: string; date?: string; time?: string }[];
      }[];
    }>("trackBookedPacket", { track_numbers: cnNumber });
    if (!result.status) {
      throw new Error(result.error || "Leopards tracking failed.");
    }
    const packet = result.packet_list?.find((p) => p.track_number === cnNumber) ?? result.packet_list?.[0];
    if (!packet) return [];

    const history = packet.history ?? [];
    if (history.length === 0) {
      const raw = packet.booked_packet_status ?? "";
      return raw
        ? [
            {
              status: normalizeLeopardsStatus(raw),
              statusRaw: raw,
              description: raw,
              timestamp: new Date().toISOString(),
            },
          ]
        : [];
    }

    return history.map((entry) => {
      const raw = entry.status ?? entry.remarks ?? "";
      const timestamp = entry.date
        ? new Date(`${entry.date} ${entry.time ?? "00:00:00"}`).toISOString()
        : new Date().toISOString();
      return {
        status: normalizeLeopardsStatus(raw),
        statusRaw: raw,
        description: entry.remarks ?? raw,
        timestamp,
      };
    });
  }
}

/**
 * Loads and decrypts the connected Leopards integration's credentials and
 * builds a {@link LeopardsClient}. Pass the service-role client —
 * `credentials_encrypted` is never exposed through the anon-key RLS
 * surface. Returns `null` when Leopards isn't connected.
 */
export async function getConnectedLeopardsClient(supabase: SupabaseClient): Promise<LeopardsClient | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "leopards")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as LeopardsCredentials;
  if (!credentials.api_key || !credentials.api_password) {
    return null;
  }
  return new LeopardsClient(credentials.api_key, credentials.api_password);
}
