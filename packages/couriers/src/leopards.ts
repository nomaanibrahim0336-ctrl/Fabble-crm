import { timingSafeEqual } from "node:crypto";

import {
  decryptCredentials,
  getEncryptionKeyFromEnv,
  resolveLeopardsStatus,
  type ShipmentStatus,
  byteaToBuffer,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

import { courierFetch, type TrackingUpdate } from "./http";

const LEOPARDS_BASE_URL = "https://merchantapi.leopardscourier.com/api";

interface LeopardsCredentials {
  api_key: string;
  api_password: string;
  webhook_secret?: string;
}

export interface LeopardsCity {
  id: string;
  name: string;
  /**
   * Shipment type codes valid for THIS city specifically — confirmed
   * against Leopards' own official WooCommerce plugin (v2.0.3), whose UI
   * repopulates its shipment-type dropdown every time the destination city
   * changes. `bookPacket`'s optional `shipment_type` field must be one of
   * a city's own values, not a global constant — sending an arbitrary one
   * (e.g. always "1") is what previously caused a live "Invalid Shipment
   * Type" booking error, which is why this field was omitted entirely
   * until now.
   */
  shipmentTypes: string[];
  allowAsOrigin: boolean;
  allowAsDestination: boolean;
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
  /** One of the destination city's own `shipmentTypes` (see {@link LeopardsCity}). Omitted from the request entirely when not given. */
  shipmentType?: string;
}

export interface LeopardsBookingResult {
  cnNumber: string;
  labelUrl: string | null;
}

export interface LeopardsLastStatus {
  cnNumber: string;
  status: ShipmentStatus;
  statusKnown?: boolean;
  statusRaw: string;
  codValue: string;
  bookingDate: string;
  deliveryDate: string | null;
}

export interface LeopardsAdviceItem {
  id: number;
  cnNumber: string;
  status: string;
  reason: string;
  shipperAdviceStatus: string;
  shipperRemarks: string;
  consigneeName: string;
  consigneeAddress: string;
  consigneeMobile: string;
  product: string;
  courDate: string;
}

export interface LeopardsPaymentDetail {
  cnNumber: string;
  billingMethod: string;
  status: string;
  invoiceChequeNo: string;
  invoiceChequeDate: string;
  paymentMethod: string;
  message: string;
  slipLink: string | null;
}

export interface LeopardsShippingCharge {
  cnNumber: string;
  billingMethod: string;
  invoiceChequeNo: string;
  invoiceChequeDate: string;
  weightCharged: string;
  shipmentCharges: string;
  codHandlingCharges: string;
}

export interface LeopardsTariffInput {
  weightGrams: number;
  shipmentTypeId: string;
  originCityId: string;
  destinationCityId: string;
  codAmount: number;
}

export interface LeopardsTariff {
  shipmentCharges: string;
  cashHandling: string;
  insuranceCharges: string;
  gstAmount: string;
  fuelSurchargeAmount: string;
}

export interface LeopardsInvoice {
  chequeNo: string;
  chequeDate: string;
  chequeHolderName: string;
  amount: string;
  bankName: string;
  paymentMethodName: string;
  payStatusName: string;
}

export interface LeopardsProofOfDelivery {
  cnNumber: string;
  cityName: string;
  arrivalDate: string;
  status: string;
  statusDetail: string;
  reason: string;
  pieces: string;
  weight: string;
  signatureUrl: string | null;
  activity: string;
}

export interface LeopardsActivityLogEntry {
  id: number;
  cnNumber: string;
  status: string;
  reason: string;
  consigneeName: string;
  shipperAdviceStatus: string;
  shipperRemarks: string;
  attemptCounter: number;
  courDate: string;
}

export interface LeopardsBank {
  bankId: number;
  bankName: string;
}

export interface LeopardsShipperDetail {
  shipmentId: string;
  name: string;
  contactPerson: string;
  email: string;
  phone: string;
  address: string;
  bankName: string;
  bankAccountNo: string;
  bankAccountTitle: string;
  bankBranch: string;
  bankAccountIban: string;
  cnic: string;
  returnAddress: string;
}

export interface LeopardsBatchBookingInput {
  consigneeName: string;
  consigneeAddress: string;
  consigneePhone: string;
  destinationCityId: string;
  codAmount: number;
  weightGrams: number;
  pieces: number;
  orderRef: string;
  /** One of the destination city's own `shipmentTypes` (see {@link LeopardsCity}). Omitted from the request entirely when not given. */
  shipmentType?: string;
}

export interface LeopardsBatchBookingResult {
  orderRef: string;
  cnNumber: string;
  labelUrl: string | null;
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

  /**
   * Status codes worth one automatic retry — gateway/proxy-layer failures
   * (Leopards runs behind Cloudflare/"CloudWAF") that are typically
   * transient, unlike a 4xx which won't succeed on retry. 429 (rate limited)
   * is included: the short backoff below often clears a burst limit.
   */
  private static readonly RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

  /** Wraps `fetch`, retrying once after a short backoff on a retryable gateway status. */
  private async fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
    const first = await courierFetch("Leopards", url, init);
    if (first.ok || !LeopardsClient.RETRYABLE_STATUS.has(first.status)) {
      return first;
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
    return courierFetch("Leopards", url, init);
  }

  /** Parses a Leopards response, raising an error that includes the response body when the request failed. */
  private async parseResponse<T>(path: string, response: Response): Promise<T> {
    const text = await response.text();
    const json = (() => {
      try {
        return JSON.parse(text) as T & { status?: number | string; error?: string };
      } catch {
        return null;
      }
    })();
    if (!response.ok || json === null) {
      // A gateway/proxy failure (e.g. Cloudflare's "504 Gateway Time-out")
      // returns an HTML error page, not JSON — dumping that markup straight
      // into the error was unreadable. Extract just the <title> (where
      // these pages put the actual reason) instead.
      if (text.trim().startsWith("<")) {
        const reason = text.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim();
        throw new Error(
          `Leopards API request to ${path} failed (${response.status}${reason ? `: ${reason}` : ""}). Leopards' service appears to be temporarily unavailable — try again in a moment.`,
        );
      }
      // Leopards sometimes returns HTTP 403 with JSON `{status:0,error:"...dormant..."}`
      // — surface their message cleanly instead of a raw JSON dump.
      const apiError = typeof json?.error === "string" ? json.error.trim() : "";
      if (apiError && /dormant|blocked and cannot make bookings/i.test(apiError)) {
        throw new Error(
          `Leopards account is dormant and cannot accept bookings. Contact Leopards support to reactivate this account, or book with PostEx instead. (${apiError})`,
        );
      }
      if (apiError) {
        throw new Error(`Leopards ${path} failed (${response.status}): ${apiError}`);
      }
      const detail = text.trim().slice(0, 500);
      throw new Error(
        `Leopards API request to ${path} failed (${response.status}).${detail ? ` ${detail}` : ""}`,
      );
    }
    return json;
  }

  private async post<T>(path: string, params: Record<string, string>): Promise<T> {
    const body = new URLSearchParams({
      api_key: this.apiKey,
      api_password: this.apiPassword,
      ...params,
    });
    const response = await this.fetchWithRetry(`${LEOPARDS_BASE_URL}/${path}/format/json/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    return this.parseResponse<T>(path, response);
  }

  /** GET-with-querystring variant, used by the read-only reporting/status endpoints. */
  private async get<T>(path: string, params: Record<string, string>): Promise<T> {
    const query = new URLSearchParams({
      api_key: this.apiKey,
      api_password: this.apiPassword,
      ...params,
    });
    const response = await this.fetchWithRetry(`${LEOPARDS_BASE_URL}/${path}/format/json/?${query.toString()}`, {});
    return this.parseResponse<T>(path, response);
  }

  /** Raw-JSON-body variant, used by the endpoints whose payload is a nested object/array. */
  private async postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await this.fetchWithRetry(`${LEOPARDS_BASE_URL}/${path}/format/json/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: this.apiKey, api_password: this.apiPassword, ...body }),
    });
    return this.parseResponse<T>(path, response);
  }

  /** `getAllCities/format/json/` — used to map our free-text city to a Leopards city ID. */
  async getCities(): Promise<LeopardsCity[]> {
    const result = await this.post<{
      status: number;
      error?: string;
      city_list?: {
        id: number;
        name: string;
        shipment_type?: (string | number)[];
        allow_as_origin?: boolean | string | number;
        allow_as_destination?: boolean | string | number;
      }[];
    }>("getAllCities", {});
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards city list.");
    }
    return (result.city_list ?? []).map((c) => ({
      id: String(c.id),
      name: c.name ?? "",
      shipmentTypes: (c.shipment_type ?? []).map((t) => String(t)),
      allowAsOrigin: c.allow_as_origin === true || c.allow_as_origin === "true" || c.allow_as_origin === 1,
      allowAsDestination:
        c.allow_as_destination === true || c.allow_as_destination === "true" || c.allow_as_destination === 1,
    }));
  }

  /** Best-effort fuzzy match of a free-text city name against the Leopards city list. */
  async findCityId(cityName: string): Promise<string | null> {
    return (await this.findDestinationCity(cityName))?.id ?? null;
  }

  /**
   * Best-effort fuzzy match of a free-text city name against Leopards' city
   * list, returning the full matched city (id, name, and — critically —
   * that city's own valid `shipmentTypes`, needed to book without
   * triggering an "Invalid Shipment Type" error). Prefers cities marked
   * `allowAsDestination`; falls back to the unfiltered list only if no
   * destination-eligible city matches, so a genuinely bookable city is
   * never missed over an overly strict filter.
   */
  async findDestinationCity(cityName: string): Promise<LeopardsCity | null> {
    const cities = await this.getCities();
    const target = cityName.trim().toLowerCase();
    const match = (pool: LeopardsCity[]): LeopardsCity | null => {
      const exact = pool.find((c) => c.name.trim().toLowerCase() === target);
      if (exact) return exact;
      const partial = pool.find(
        (c) => c.name.trim().toLowerCase().includes(target) || target.includes(c.name.trim().toLowerCase()),
      );
      return partial ?? null;
    };
    const destinationCities = cities.filter((c) => c.allowAsDestination);
    return match(destinationCities) ?? match(cities);
  }

  /** `bookPacket/format/json/` — books a COD packet and returns the consignment number. */
  async bookShipment(input: LeopardsBookingInput): Promise<LeopardsBookingResult> {
    const result = await this.post<{
      status: number;
      error?: string;
      // Confirmed against a real live response AND Leopards' own official
      // plugin (`leopards_book_packet()` reads `$curl_response->track_number`
      // directly): bookPacket's success response puts `track_number`/
      // `slip_link` at the TOP LEVEL, with no `packet_list` wrapper at all.
      // The previous packet_list-only parsing meant every successful
      // booking was read as a failure — the order's claim got released and
      // the real CN was never saved, orphaning a live shipment on
      // Leopards' side (confirmed live: CN KI7539184698, order #1001; the
      // same failure mode as the earlier HUB-1001/KI7539140126 incident,
      // which was worked around with a manual SQL reconciliation rather
      // than fixed at the root cause). `packet_list` is kept as a fallback
      // in case some account/response variant does wrap it after all.
      track_number?: string;
      slip_link?: string;
      packet_list?: { track_number?: string; slip_link?: string }[];
    }>("bookPacket", {
      booked_packet_weight: String(Math.max(1, Math.round(input.weightGrams / 1000))),
      booked_packet_no_piece: String(input.pieces),
      booked_packet_collect_amount: input.codAmount.toFixed(2),
      booked_packet_order_id: input.orderRef,
      order_id: input.orderRef,
      // Leopards' real field names for the recipient are "consignment_*",
      // not "consignee_*" (confirmed against their PHP SDK and matching
      // batchBookPacketsv2 below) — the old consignee_* keys were silently
      // ignored by their API, which is why it kept reporting these as
      // missing even though we were sending values under the wrong keys.
      consignment_name_eng: input.consigneeName,
      consignment_email: "",
      consignment_phone: input.consigneePhone,
      consignment_address: input.consigneeAddress,
      origin_city: "self",
      destination_city: input.destinationCityId,
      // Leopards' bookPacket requires either a registered shipment_id OR the
      // shipper's name/email/phone/address inline (their "shipment id field
      // is required when shipment name eng is not present" validation, seen
      // live in production) — "self" is their documented magic value that
      // resolves to the account's default shipper, and special_instructions
      // is unconditionally required. batchBookPacketsv2 below already sends
      // these; this endpoint was missing them entirely.
      shipment_name_eng: "self",
      shipment_email: "self",
      shipment_phone: "self",
      shipment_address: "self",
      special_instructions: "N/A",
      // shipment_type IS a real bookPacket field — confirmed against
      // Leopards' own official WooCommerce plugin — but valid values are
      // PER DESTINATION CITY, not a global constant. Sending an arbitrary
      // value (e.g. always "1") is what previously caused a live "Invalid
      // Shipment Type" error, so this is only included when the caller has
      // resolved a value from that specific city's own `shipmentTypes`
      // (see `findDestinationCity`) — omitted entirely otherwise, which
      // makes Leopards apply the account's default service type.
      ...(input.shipmentType ? { shipment_type: input.shipmentType } : {}),
    });
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      const apiError = (result.error || "Leopards booking failed.").trim();
      if (/dormant|blocked and cannot make bookings/i.test(apiError)) {
        throw new Error(
          `Leopards account is dormant and cannot accept bookings. Contact Leopards support to reactivate this account, or book with PostEx instead. (${apiError})`,
        );
      }
      throw new Error(apiError);
    }
    // Top-level fields are the real, confirmed shape (see the comment
    // above); packet_list is a defensive fallback only.
    const trackNumber = result.track_number || result.packet_list?.[0]?.track_number;
    const slipLink = result.slip_link ?? result.packet_list?.[0]?.slip_link ?? null;
    if (!trackNumber) {
      // Leopards reported success (status: 1) but neither the top-level
      // fields nor packet_list had a track_number — a genuinely unexplained
      // response shape, not a normal validation failure (those come back as
      // status: 0 with an error string). Include the raw response instead
      // of a flat generic message, so if this recurs there's real evidence
      // to diagnose from rather than another guess.
      throw new Error(
        `Leopards booking response did not include a tracking number. Raw response: ${JSON.stringify(result)}`,
      );
    }
    return { cnNumber: trackNumber, labelUrl: slipLink };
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
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Leopards tracking failed.");
    }
    const packet = result.packet_list?.find((p) => p.track_number === cnNumber) ?? result.packet_list?.[0];
    if (!packet) return [];

    const history = packet.history ?? [];
    if (history.length === 0) {
      const raw = packet.booked_packet_status ?? "";
      const mapped = resolveLeopardsStatus(raw);
      return raw
        ? [
            {
              status: mapped ?? "in_transit",
              statusKnown: mapped !== null,
              statusRaw: raw,
              description: raw,
              timestamp: new Date().toISOString(),
            },
          ]
        : [];
    }

    const updates = history.map((entry) => {
      const raw = entry.status?.trim() || entry.remarks?.trim() || "";
      const mapped = resolveLeopardsStatus(raw);
      const parsedDate = entry.date ? new Date(`${entry.date} ${entry.time ?? "00:00:00"}`) : null;
      const timestamp = parsedDate && Number.isFinite(parsedDate.getTime()) ? parsedDate.toISOString() : new Date().toISOString();
      return {
        status: mapped ?? "in_transit",
        statusKnown: mapped !== null,
        statusRaw: raw,
        description: entry.remarks ?? raw,
        timestamp,
      };
    });
    // The history may be returned newest first. The packet's own status is
    // the current snapshot, so do not mistake an old final history entry for
    // the shipment's current state.
    const currentRaw = packet.booked_packet_status?.trim();
    if (currentRaw && updates.at(-1)?.statusRaw !== currentRaw) {
      const mapped = resolveLeopardsStatus(currentRaw);
      updates.push({ status: mapped ?? "in_transit", statusKnown: mapped !== null,
        statusRaw: currentRaw, description: currentRaw, timestamp: new Date().toISOString() });
    }
    return updates;
  }

  /** `cancelBookedPackets/format/json/` — cancels one or more not-yet-picked packets. */
  async cancelShipment(cnNumbers: string[]): Promise<void> {
    const result = await this.post<{ status: number | string; error?: string | Record<string, string> }>(
      "cancelBookedPackets",
      { cn_numbers: cnNumbers.join(",") },
    );
    if (Number(result.status) !== 1) {
      const message =
        typeof result.error === "string" ? result.error : Object.values(result.error ?? {}).join(", ");
      throw new Error(message || "Leopards cancel failed.");
    }
  }

  /**
   * `getBookedPacketLastStatus/format/json/` — bulk last-known status for
   * every packet booked in a date range. Powers the "Sync now" bulk refresh,
   * which is far cheaper than polling each CN individually via `track()`.
   */
  async getLastStatusByDateRange(fromDate: string, toDate: string): Promise<LeopardsLastStatus[]> {
    const result = await this.get<{
      status: number;
      error?: string;
      packet_list?: {
        tracking_number: string;
        booked_packet_status?: string;
        cod_value?: string;
        booking_date?: string;
        delivery_date?: string;
      }[];
    }>("getBookedPacketLastStatus", { from_date: fromDate, to_date: toDate });
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards status batch.");
    }
    return (result.packet_list ?? []).map((p) => ({
      cnNumber: p.tracking_number,
      status: resolveLeopardsStatus(p.booked_packet_status ?? "") ?? "in_transit",
      statusKnown: resolveLeopardsStatus(p.booked_packet_status ?? "") !== null,
      statusRaw: p.booked_packet_status ?? "",
      codValue: p.cod_value ?? "0",
      bookingDate: p.booking_date ?? "",
      deliveryDate: p.delivery_date ?? null,
    }));
  }

  /**
   * `shipperAdviceList/format/json/` — packets currently held for shipper
   * instruction (failed delivery attempts awaiting a decision). Each item's
   * `id` + `cnNumber` is required by {@link updateAdvice}.
   */
  async getAdviceList(
    params: { status?: string; cnNumber?: string; fromDate?: string; toDate?: string; start?: number; length?: number } = {},
  ): Promise<LeopardsAdviceItem[]> {
    const result = await this.postJson<{
      status: string | number;
      error?: string;
      totalrecords?: number;
      data?: {
        id: number;
        cn_number: string;
        status?: string;
        reason?: string;
        shipper_advice_status?: string;
        shipper_remarks?: string;
        consignee_name?: string;
        consignee_address?: string;
        consignee_mobile?: string;
        product?: string;
        cour_date?: string;
      }[];
    }>("shipperAdviceList", {
      product: "",
      status: params.status ?? "",
      origionID: "",
      destinationID: "",
      dateFrom: params.fromDate ?? "",
      toDate: params.toDate ?? "",
      Cn_number: params.cnNumber ?? "",
      start: params.start ?? 0,
      length: params.length ?? 100,
    });
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards shipper advice list.");
    }
    return (result.data ?? []).map((item) => ({
      id: item.id,
      cnNumber: item.cn_number,
      status: item.status ?? "",
      reason: item.reason ?? "",
      shipperAdviceStatus: item.shipper_advice_status ?? "",
      shipperRemarks: item.shipper_remarks ?? "",
      consigneeName: item.consignee_name ?? "",
      consigneeAddress: item.consignee_address ?? "",
      consigneeMobile: item.consignee_mobile ?? "",
      product: item.product ?? "",
      courDate: item.cour_date ?? "",
    }));
  }

  /**
   * `updateShipperAdvice/format/json/` — instructs Leopards to either
   * release a held packet for re-delivery ('RA') or send it back to us
   * ('RT'), with a remark. This is the API-native equivalent of "filing a
   * complaint to stop a return."
   */
  async updateAdvice(items: { id: number; cnNumber: string; status: "RA" | "RT"; remarks: string }[]): Promise<void> {
    const result = await this.postJson<{ status: string | number; error?: string }>("updateShipperAdvice", {
      data: items.map((item) => ({
        id: item.id,
        cn_number: item.cnNumber,
        shipper_advice_status: item.status,
        shipper_remarks: item.remarks,
      })),
    });
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to update Leopards shipper advice.");
    }
  }

  /** `getShipmentDetailsByOrderID/format/json/` — looks up booked packets by our order ID(s). */
  async getShipmentDetailsByOrderId(orderIds: string[]): Promise<Record<string, unknown>[]> {
    const result = await this.postJson<{ status: number; error?: string; data?: Record<string, unknown>[] }>(
      "getShipmentDetailsByOrderID",
      { shipment_order_id: orderIds },
    );
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load shipment details.");
    }
    return result.data ?? [];
  }

  /** `getPaymentDetails/format/json/` — COD payment/settlement status per CN, for billing reconciliation. */
  async getPaymentDetails(cnNumbers: string[]): Promise<LeopardsPaymentDetail[]> {
    const result = await this.get<{
      status: number;
      error?: string;
      payment_list?: {
        booked_packet_cn: string | number;
        billing_method?: string;
        status?: string;
        invoice_cheque_no?: string;
        invoice_cheque_date?: string;
        payment_method?: string;
        message?: string;
        slip_link?: string;
      }[];
    }>("getPaymentDetails", { cn_numbers: cnNumbers.join(",") });
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards payment details.");
    }
    return (result.payment_list ?? []).map((p) => ({
      cnNumber: String(p.booked_packet_cn),
      billingMethod: p.billing_method ?? "",
      status: p.status ?? "",
      invoiceChequeNo: p.invoice_cheque_no ?? "",
      invoiceChequeDate: p.invoice_cheque_date ?? "",
      paymentMethod: p.payment_method ?? "",
      message: p.message ?? "",
      slipLink: p.slip_link ?? null,
    }));
  }

  /** `getShippingCharges/format/json/` — per-CN freight/handling charges, for billing reconciliation. */
  async getShippingCharges(cnNumbers: string[]): Promise<LeopardsShippingCharge[]> {
    const result = await this.get<{
      status: number;
      error?: string;
      data?: {
        cn_number: string;
        billing_method?: string;
        invoice_cheque_no?: string;
        invoice_cheque_date?: string;
        weight_charged?: string;
        shipment_charges?: string;
        cash_handling_charges?: string;
      }[];
    }>("getShippingCharges", { cn_numbers: cnNumbers.join(",") });
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards shipping charges.");
    }
    return (result.data ?? []).map((d) => ({
      cnNumber: d.cn_number,
      billingMethod: d.billing_method ?? "",
      invoiceChequeNo: d.invoice_cheque_no ?? "",
      invoiceChequeDate: d.invoice_cheque_date ?? "",
      weightCharged: d.weight_charged ?? "",
      shipmentCharges: d.shipment_charges ?? "",
      codHandlingCharges: d.cash_handling_charges ?? "",
    }));
  }

  /** `getTariffDetails/format/json/` — quotes freight charges for a hypothetical shipment (rate calculator). */
  async getTariffDetails(input: LeopardsTariffInput): Promise<LeopardsTariff> {
    const result = await this.get<{
      status: number;
      error?: string;
      packet_charges?: {
        shipment_charges?: string;
        cash_handling?: string;
        insurance_charges?: string;
        gst_amount?: string;
        fuel_surcharge_amount?: string;
      };
    }>("getTariffDetails", {
      packet_weight: String(input.weightGrams),
      shipment_type: input.shipmentTypeId,
      origin_city: input.originCityId,
      destination_city: input.destinationCityId,
      cod_amount: input.codAmount.toFixed(2),
    });
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards tariff.");
    }
    const c = result.packet_charges ?? {};
    return {
      shipmentCharges: c.shipment_charges ?? "0",
      cashHandling: c.cash_handling ?? "0",
      insuranceCharges: c.insurance_charges ?? "0",
      gstAmount: c.gst_amount ?? "0",
      fuelSurchargeAmount: c.fuel_surcharge_amount ?? "0",
    };
  }

  /** `getInvoices/format/json/` — list of payment cheques/transfers issued to us by Leopards. */
  async getInvoices(): Promise<LeopardsInvoice[]> {
    const result = await this.get<{
      status: number;
      error?: string;
      data?: {
        invoice_cheque_no?: string;
        invoice_cheque_date?: string;
        invoice_cheque_holder_name?: string;
        invoice_cheque_amount?: string;
        bank_name?: string;
        payment_method_name?: string;
        pay_status_name?: string;
      }[];
    }>("getInvoices", {});
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards invoices.");
    }
    return (result.data ?? []).map((d) => ({
      chequeNo: d.invoice_cheque_no ?? "",
      chequeDate: d.invoice_cheque_date ?? "",
      chequeHolderName: d.invoice_cheque_holder_name ?? "",
      amount: d.invoice_cheque_amount ?? "0",
      bankName: d.bank_name ?? "",
      paymentMethodName: d.payment_method_name ?? "",
      payStatusName: d.pay_status_name ?? "",
    }));
  }

  /** `getElectronicProofOfDelivery/format/json/` — delivery proof (signature, GPS, timestamp) for a single CN. */
  async getElectronicProofOfDelivery(cnNumber: string): Promise<LeopardsProofOfDelivery | null> {
    const result = await this.get<{
      status: number;
      error?: string;
      data?: Record<string, Record<string, unknown>>;
    }>("getElectronicProofOfDelivery", { cn_number: cnNumber });
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load proof of delivery.");
    }
    const entry = result.data?.[cnNumber];
    if (!entry) return null;
    return {
      cnNumber: String(entry.CN_Number ?? cnNumber),
      cityName: String(entry.City_Name ?? ""),
      arrivalDate: String(entry.Arrival_Date ?? ""),
      status: String(entry.Status ?? ""),
      statusDetail: String(entry.Status_Detail ?? ""),
      reason: String(entry.Reason ?? ""),
      pieces: String(entry.Pcs ?? ""),
      weight: String(entry.Weight ?? ""),
      signatureUrl: (entry.Sig_Url as string) ?? null,
      activity: String(entry.Activity ?? ""),
    };
  }

  /** `activityLog/format/json/` — full per-packet activity/audit trail (status changes, advices, attempts). */
  async getActivityLog(
    params: { cnNumber?: string; status?: string; start?: number; length?: number } = {},
  ): Promise<LeopardsActivityLogEntry[]> {
    const result = await this.postJson<{
      status: string | number;
      error?: string;
      data?: {
        id: number;
        cn_number: string;
        status?: string;
        reason?: string;
        consignee_name?: string;
        shipper_advice_status?: string;
        shipper_remarks?: string;
        attempt_counter?: number;
        cour_date?: string;
      }[];
    }>("activityLog", {
      product: "",
      status: params.status ?? "",
      Cn_number: params.cnNumber ?? "",
      start: params.start ?? 0,
      length: params.length ?? 100,
    });
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards activity log.");
    }
    return (result.data ?? []).map((d) => ({
      id: d.id,
      cnNumber: d.cn_number,
      status: d.status ?? "",
      reason: d.reason ?? "",
      consigneeName: d.consignee_name ?? "",
      shipperAdviceStatus: d.shipper_advice_status ?? "",
      shipperRemarks: d.shipper_remarks ?? "",
      attemptCounter: d.attempt_counter ?? 0,
      courDate: d.cour_date ?? "",
    }));
  }

  /** `generateLoadSheet/format/json/` — bundles CNs into a courier load sheet, returns its ID for printing. */
  async generateLoadSheet(cnNumbers: string[], courierName: string, courierCode: string): Promise<string> {
    const result = await this.postJson<{
      status: string | number;
      error?: string | Record<string, string>;
      load_sheet_id?: string;
    }>("generateLoadSheet", { cn_numbers: cnNumbers, courier_name: courierName, courier_code: courierCode });
    if (Number(result.status) !== 1 || !result.load_sheet_id) {
      // Leopards' own official plugin requires courier_name/courier_code to
      // be real, non-empty values entered by the merchant (the pickup
      // rider's name and an internal code they assign) before it will even
      // submit — they are NOT a magic "self" default the way some bookPacket
      // fields are. Surface the real error object (this endpoint, like
      // cancelBookedPackets/getShipperDetails, can return error as an
      // object keyed by field) instead of a generic message that hides
      // whether that's actually what Leopards is rejecting.
      const message =
        typeof result.error === "string"
          ? result.error
          : result.error
            ? Object.values(result.error).join(", ")
            : "Failed to generate Leopards load sheet.";
      throw new Error(message || "Failed to generate Leopards load sheet.");
    }
    return result.load_sheet_id;
  }

  /** `downloadLoadSheet/` (PDF response) — fetches the printable load sheet for a previously generated sheet ID. */
  async downloadLoadSheetPdf(loadSheetId: string): Promise<ArrayBuffer> {
    const response = await this.fetchWithRetry(`${LEOPARDS_BASE_URL}/downloadLoadSheet/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: this.apiKey,
        api_password: this.apiPassword,
        load_sheet_id: Number(loadSheetId),
        response_type: "PDF",
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Leopards load sheet download failed (${response.status}).${LeopardsClient.RETRYABLE_STATUS.has(response.status) ? " Leopards' service appears to be temporarily unavailable — try again in a moment." : ""}`,
      );
    }
    return response.arrayBuffer();
  }

  /** `getBankList/format/json/` — banks Leopards can settle COD payments to (for account reference, read-only). */
  async getBankList(): Promise<LeopardsBank[]> {
    const result = await this.postJson<{
      status: number;
      error?: string;
      bank_list?: { bank_id: number; bank_name_eng: string }[];
    }>("getBankList", {});
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      throw new Error(result.error || "Failed to load Leopards bank list.");
    }
    return (result.bank_list ?? []).map((b) => ({ bankId: b.bank_id, bankName: b.bank_name_eng }));
  }

  /** `getShipperDetails/format/json/` — our own registered shipper/account & settlement bank details. */
  async getShipperDetails(): Promise<LeopardsShipperDetail[]> {
    const result = await this.get<{
      status: number;
      error?: string | Record<string, unknown>;
      data?: {
        shipment_id?: string;
        shipment_name_eng?: string;
        shipment_contact_person?: string;
        shipment_email?: string;
        shipment_phone?: string;
        shipment_address?: string;
        bank_name_eng?: string;
        bank_account_no?: string;
        bank_account_title?: string;
        bank_branch?: string;
        bank_account_iban_no?: string;
        cnic?: string;
        return_address?: string;
      }[];
    }>("getShipperDetails", {});
    // Leopards' `status` field is documented as 1/0 but this API is known to
    // send it as either a number or a numeric string ("0") on error — some
    // endpoints in this file already guard with Number(...) !== 1 for that
    // reason. `!result.status` misreads a string "0" as truthy (success),
    // silently swallowing the error instead of throwing.
    if (Number(result.status) !== 1) {
      const message =
        typeof result.error === "string"
          ? result.error
          : result.error
            ? Object.values(result.error).join(", ")
            : "Failed to load Leopards shipper details.";
      throw new Error(message || "Failed to load Leopards shipper details.");
    }
    return (result.data ?? []).map((d) => ({
      shipmentId: d.shipment_id ?? "",
      name: d.shipment_name_eng ?? "",
      contactPerson: d.shipment_contact_person ?? "",
      email: d.shipment_email ?? "",
      phone: d.shipment_phone ?? "",
      address: d.shipment_address ?? "",
      bankName: d.bank_name_eng ?? "",
      bankAccountNo: d.bank_account_no ?? "",
      bankAccountTitle: d.bank_account_title ?? "",
      bankBranch: d.bank_branch ?? "",
      bankAccountIban: d.bank_account_iban_no ?? "",
      cnic: d.cnic ?? "",
      returnAddress: d.return_address ?? "",
    }));
  }

  /**
   * `batchBookPacketsv2/format/json/` — books many packets in a single API
   * call instead of looping `bookShipment()` once per order; used by the
   * Orders bulk-booking action to cut request volume for large batches.
   */
  async batchBookPackets(inputs: LeopardsBatchBookingInput[]): Promise<LeopardsBatchBookingResult[]> {
    const result = await this.postJson<{
      status: number | string;
      error?: string | Record<string, unknown>;
      data?: { track_number?: string; booked_packet_order_id?: string; slip_link?: string }[];
    }>("batchBookPacketsv2", {
      packets: inputs.map((input) => ({
        booked_packet_weight: Math.max(1, Math.round(input.weightGrams / 1000)),
        booked_packet_no_piece: input.pieces,
        booked_packet_collect_amount: Math.round(input.codAmount),
        booked_packet_order_id: input.orderRef,
        origin_city: "self",
        destination_city: input.destinationCityId,
        shipment_id: "self",
        shipment_name_eng: "self",
        shipment_email: "self",
        shipment_phone: "self",
        shipment_address: "self",
        consignment_name_eng: input.consigneeName,
        consignment_phone: input.consigneePhone,
        consignment_address: input.consigneeAddress,
        special_instructions: "N/A",
        // See the comment in `bookShipment` — only sent when resolved from
        // this specific destination city's own valid values.
        ...(input.shipmentType ? { shipment_type: input.shipmentType } : {}),
      })),
    });
    if (Number(result.status) !== 1) {
      const message =
        typeof result.error === "string"
          ? result.error
          : result.error
            ? Object.values(result.error).join(", ")
            : "Leopards batch booking failed.";
      throw new Error(message || "Leopards batch booking failed.");
    }
    return (result.data ?? []).map((d) => ({
      orderRef: d.booked_packet_order_id ?? "",
      cnNumber: d.track_number ?? "",
      labelUrl: d.slip_link ?? null,
    }));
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

  const envelope = byteaToBuffer(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as LeopardsCredentials;
  if (!credentials.api_key || !credentials.api_password) {
    return null;
  }
  return new LeopardsClient(credentials.api_key, credentials.api_password);
}

/**
 * Loads and decrypts the connected Leopards integration's credentials
 * (including the optional Push API `webhook_secret`), or `null` if not
 * connected. Used by the Push API webhook receiver to verify the inbound
 * shared secret.
 */
export async function getConnectedLeopardsCredentials(
  supabase: SupabaseClient,
): Promise<LeopardsCredentials | null> {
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

  const envelope = byteaToBuffer(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as LeopardsCredentials;
  if (!credentials.api_key || !credentials.api_password) {
    return null;
  }
  return credentials;
}

/** Timing-safe comparison of the inbound Push API header against the stored shared secret. */
export function verifyLeopardsPushSecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
