import {
  decryptCredentials,
  getEncryptionKeyFromEnv,
  formatPhoneLocalPK,
  resolvePostExStatus,
  type ShipmentStatus,
  byteaToBuffer,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";

import { courierFetch, type TrackingUpdate } from "./http";

const POSTEX_BASE_URL = "https://api.postex.pk/services/integration/api/order";

/**
 * PostEx create-order expects `03xxxxxxxxx`. Uses shared PK local formatting.
 */
export function formatPhoneForPostEx(phone: string): string {
  return formatPhoneLocalPK(phone) ?? phone;
}

function toPostExLocalPhone(e164Phone: string): string {
  return formatPhoneForPostEx(e164Phone);
}

function postExApiError(path: string, status: number, payload: unknown): Error {
  if (payload && typeof payload === "object") {
    const message = (payload as { statusMessage?: string }).statusMessage;
    const code = (payload as { statusCode?: string }).statusCode;
    if (message) {
      return new Error(`PostEx API request to ${path} failed (${status}${code ? `, code ${code}` : ""}): ${message}`);
    }
  }
  return new Error(`PostEx API request to ${path} failed (${status}).`);
}

interface PostExCredentials {
  token: string;
  pickup_address_code?: string;
  webhook_secret?: string;
}

/**
 * PostEx's Order Types API (`get-order-types`) lists the account's supported
 * types as "Normal" / "Reversed" / "Replacement", but the Order Creation
 * API's own `orderType` field documents the value it actually accepts as
 * "Normal" / "Reverse" / "Replacement" (singular, not "Reversed") — the two
 * sections of PostEx's own guide disagree on the exact spelling. This type
 * follows the Order Creation API's field docs (§3.5.2), since that's the
 * value actually submitted when booking.
 */
export type PostExOrderType = "Normal" | "Reverse" | "Replacement";

export interface PostExBookingInput {
  consigneeName: string;
  consigneePhone: string;
  consigneeAddress: string;
  cityName: string;
  codAmount: number;
  pieces: number;
  orderRef: string;
  /**
   * Defaults to "Normal" (a standard forward delivery) when omitted.
   * "Reverse"/"Replacement" book a return-pickup or replacement job with
   * PostEx directly — the rest of this app's order status machine has no
   * concept of those flows, so picking one here only affects what PostEx
   * itself does with the shipment, not how the Orders module tracks it.
   */
  orderType?: PostExOrderType;
}

export interface PostExBookingResult {
  cnNumber: string;
  labelUrl: string | null;
}

export interface PostExOrderStatus {
  trackingNumber: string;
  orderRefNumber: string;
  status: ShipmentStatus;
  statusKnown?: boolean;
  statusRaw: string;
  /** `orderDeliveryDate`, when PostEx includes it — documented as optional. */
  deliveryDate: string | null;
  customerName?: string;
  customerPhone?: string;
  deliveryAddress?: string;
  cityName?: string;
  codAmount?: number;
}

/** PostEx APIs return statusCode as string `"200"` or occasionally numeric 200. */
export function isPostExSuccessStatusCode(statusCode: string | number | undefined): boolean {
  return String(statusCode ?? "") === "200";
}

type PostExOrderListApiRow = {
  trackingResponse?: {
    trackingNumber?: string;
    orderRefNumber?: string;
    transactionStatus?: string;
    orderDeliveryDate?: string;
    customerName?: string;
    customerPhone?: string;
    deliveryAddress?: string;
    cityName?: string;
    invoicePayment?: number;
  };
  trackingNumber?: string;
  orderRefNumber?: string;
  transactionStatus?: string;
  orderDeliveryDate?: string;
  customerName?: string;
  customerPhone?: string;
  deliveryAddress?: string;
  cityName?: string;
  invoicePayment?: number;
};

/**
 * Normalizes PostEx `get-all-order` rows whether they arrive under `dist`,
 * `data`, or as flat `trackingResponse` objects (same shapes as webhooks).
 */
export function parsePostExOrderListEntries(payload: {
  dist?: PostExOrderListApiRow[];
  data?: PostExOrderListApiRow[];
}): PostExOrderStatus[] {
  const rawEntries: PostExOrderListApiRow[] = [...(payload.dist ?? []), ...(payload.data ?? [])];
  const orders: PostExOrderStatus[] = [];

  for (const entry of rawEntries) {
    const tr = entry.trackingResponse ?? entry;
    const trackingNumber = (tr.trackingNumber ?? entry.trackingNumber ?? "").trim();
    if (!trackingNumber) continue;
    const rawStatus = (tr.transactionStatus ?? entry.transactionStatus ?? "").trim();
    const mapped = resolvePostExStatus(rawStatus);
    const status = mapped ?? "in_transit";
    orders.push({
      trackingNumber,
      orderRefNumber: tr.orderRefNumber ?? entry.orderRefNumber ?? "",
      status,
      statusKnown: mapped !== null,
      statusRaw: rawStatus,
      deliveryDate: tr.orderDeliveryDate ?? entry.orderDeliveryDate ?? null,
      customerName: tr.customerName ?? entry.customerName,
      customerPhone: tr.customerPhone ?? entry.customerPhone,
      deliveryAddress: tr.deliveryAddress ?? entry.deliveryAddress,
      cityName: tr.cityName ?? entry.cityName,
      codAmount: tr.invoicePayment ?? entry.invoicePayment,
    });
  }

  return orders;
}

export interface PostExOperationalCity {
  name: string;
  countryName: string;
  isPickupCity: boolean;
  isDeliveryCity: boolean;
}

export interface PostExPickupAddress {
  addressCode: string;
  cityName: string;
  address: string;
  contactPersonName: string;
  phone1: string;
  phone2: string;
}

/**
 * PostEx `generate-load-sheet` expects `pickupAddress` to match the merchant
 * warehouse **label** from get-merchant-address (`address`), not
 * create-order's `pickupAddressCode`. Try sensible variants in order.
 */
export function buildPostExLoadSheetPickupAddressCandidates(record: PostExPickupAddress): string[] {
  const code = record.addressCode.trim();
  const street = record.address.trim();
  const city = record.cityName.trim();
  const withCity = street && city ? `${street}, ${city}` : street;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [street, withCity, code]) {
    const key = candidate.trim();
    if (!key || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    out.push(key);
  }
  return out;
}

export interface PostExPaymentStatus {
  orderRefNumber: string;
  trackingNumber: string;
  /** Whether the COD payment for this order has been settled to the merchant. */
  settled: boolean;
  settlementDate: string | null;
  upfrontPaymentDate: string | null;
  cprNumber1: string | null;
  reservePaymentDate: string | null;
  cprNumber2: string | null;
}

export interface PostExShipperAdviceEntry {
  remarks: string;
  remarksDate: string;
  username: string;
}

/** `statusId` for {@link PostExClient.saveShipperAdvice} — PostEx's own instruction codes. */
export type PostExAdviceStatusId = 1 | 2; // 1 = Mark Return Requested, 2 = Mark Retry Attempt

export interface PostExUnbookedOrder {
  trackingNumber: string;
  orderRefNumber: string;
  customerName: string;
  customerPhone: string;
  cityName: string;
  invoicePayment: number;
  transactionDate: string;
}

export interface CreatePostExPickupAddressInput {
  address: string;
  /** 1 = Return, 2 = Pickup. */
  addressTypeId: 1 | 2;
  cityName: string;
  contactPersonName: string;
  phone1: string;
  phone2: string;
  phone3?: string;
  wareHouseManagerName?: string;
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

  private async request<T>(path: string, init: { method: "GET" | "POST" | "PUT"; body?: unknown }): Promise<T> {
    const response = await courierFetch("PostEx", `${POSTEX_BASE_URL}${path}`, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        token: this.token,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const json = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || json === null) {
      throw postExApiError(path, response.status, json);
    }
    return json;
  }

  /** Pickup warehouse code used for create-order (validated against PostEx). */
  async getBookingPickupAddressCode(): Promise<string> {
    return this.resolvePickupAddressCode();
  }

  /** PostEx requires a pickup warehouse code for most merchant accounts. */
  private async resolvePickupAddressCode(): Promise<string> {
    const addresses = await this.getPickupAddresses();
    const withCodes = addresses
      .map((a) => ({ ...a, code: a.addressCode.trim() }))
      .filter((a) => a.code.length > 0);

    const configured = this.pickupAddressCode?.trim();
    if (configured) {
      const match = withCodes.find((a) => a.code.toLowerCase() === configured.toLowerCase());
      if (match) return match.code;
      const valid = withCodes.map((a) => a.code);
      throw new Error(
        valid.length > 0
          ? `PostEx pickup address code '${configured}' is not valid for this account. Valid code(s): ${valid.join(", ")}. In Settings → Integrations → PostEx, choose "Pickup address" or Reconnect and pick from the list.`
          : `PostEx pickup address code '${configured}' could not be verified — no pickup addresses returned for this token. Add a pickup warehouse in PostEx, then update the code in Settings → Integrations.`,
      );
    }

    if (withCodes.length === 1) {
      return withCodes[0]!.code;
    }

    if (withCodes.length > 1) {
      throw new Error(
        `PostEx pickup address code is required (${withCodes.length} warehouses on file: ${withCodes.map((a) => a.code).join(", ")}). In Settings → Integrations → PostEx, open "Pickup address" and select one.`,
      );
    }

    throw new Error(
      "PostEx has no pickup address on this account. Create one in PostEx (or Courier → Billing → add address), then set the pickup address code in Settings → Integrations → PostEx.",
    );
  }

  /** Pickup warehouse row for load-sheet generation (code from settings or override). */
  private async resolvePickupWarehouseRecord(pickupCodeOverride?: string): Promise<PostExPickupAddress> {
    const addresses = await this.getPickupAddresses();
    const withCodes = addresses
      .map((a) => ({ ...a, code: a.addressCode.trim() }))
      .filter((a) => a.code.length > 0);

    const targetCode =
      pickupCodeOverride?.trim() ||
      this.pickupAddressCode?.trim() ||
      (withCodes.length === 1 ? withCodes[0]!.code : "");

    if (!targetCode) {
      if (withCodes.length > 1) {
        throw new Error(
          `PostEx pickup address code is required (${withCodes.length} warehouses on file: ${withCodes.map((a) => a.code).join(", ")}). In Settings → Integrations → PostEx, open "Pickup address" and select one.`,
        );
      }
      throw new Error(
        "PostEx has no pickup address on this account. Create one in PostEx, then set the pickup warehouse in Settings → Integrations → PostEx.",
      );
    }

    const match = withCodes.find((a) => a.code.toLowerCase() === targetCode.toLowerCase());
    if (!match) {
      const valid = withCodes.map((a) => a.code);
      throw new Error(
        valid.length > 0
          ? `PostEx pickup address code '${targetCode}' is not valid for this account. Valid code(s): ${valid.join(", ")}. In Settings → Integrations → PostEx, choose "Pickup address".`
          : `PostEx pickup address code '${targetCode}' could not be verified — no pickup addresses returned for this token.`,
      );
    }
    return match;
  }

  /**
   * Variant for the two endpoints (Airway Bill, Generate Load Sheet) that
   * return a raw PDF body rather than the standard `{ statusCode, dist }`
   * JSON envelope every other endpoint uses.
   */
  private async requestPdf(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<ArrayBuffer> {
    const response = await courierFetch("PostEx", `${POSTEX_BASE_URL}${path}`, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        token: this.token,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`PostEx API request to ${path} failed (${response.status}).${detail ? ` ${detail.slice(0, 300)}` : ""}`);
    }
    return response.arrayBuffer();
  }

  /** `POST /v3/create-order` — books a COD order and returns the tracking number. */
  async bookShipment(input: PostExBookingInput): Promise<PostExBookingResult> {
    const pickupAddressCode = await this.resolvePickupAddressCode();
    const orderRefNumber = input.orderRef.replace(/^#+/, "").trim();
    const customerPhone = toPostExLocalPhone(input.consigneePhone);
    if (!/^03\d{9}$/.test(customerPhone)) {
      throw new Error(
        `PostEx requires customer phone in 03xxxxxxxxx format; got '${customerPhone}'. Update the order shipping phone.`,
      );
    }

    const result = await this.request<{
      statusCode: string;
      statusMessage?: string;
      dist?: { trackingNumber?: string };
    }>("/v3/create-order", {
      method: "POST",
      body: {
        cityName: input.cityName,
        customerName: input.consigneeName,
        customerPhone,
        deliveryAddress: input.consigneeAddress,
        invoicePayment: String(Math.max(0, Math.round(input.codAmount))),
        invoiceDivision: 1,
        items: input.pieces,
        orderDetail: `Order ${orderRefNumber}`,
        orderRefNumber,
        orderType: input.orderType ?? "Normal",
        pickupAddressCode,
      },
    });
    if (result.statusCode !== "200") {
      const message = result.statusMessage || "PostEx booking failed.";
      if (/pickup address code/i.test(message)) {
        throw new Error(
          `${message} Open Settings → Integrations → PostEx → "Pickup address" and select the warehouse code PostEx shows for your account (Courier → Billing also lists them).`,
        );
      }
      throw new Error(message);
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
      statusCode: string | number;
      statusMessage?: string;
      dist?: {
        transactionStatus?: string;
        transactionStatusHistory?: {
          transactionStatusMessage?: string;
          transactionStatusMessageCode?: string;
        }[];
      };
    }>(`/v1/track-order/${encodeURIComponent(cnNumber)}`, { method: "GET" });
    if (!isPostExSuccessStatusCode(result.statusCode)) {
      throw new Error(result.statusMessage || "PostEx tracking failed.");
    }

    const history = result.dist?.transactionStatusHistory ?? [];
    const updates = history.map((entry) => {
      const raw = entry.transactionStatusMessage ?? "";
      const mapped = resolvePostExStatus(raw, entry.transactionStatusMessageCode);
      return {
        status: mapped ?? "in_transit",
        statusKnown: mapped !== null,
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
    // Prefer the current overall status over a history array whose ordering
    // is not guaranteed by the API response.
    const currentRaw = result.dist?.transactionStatus?.trim();
    if (currentRaw && updates.at(-1)?.statusRaw !== currentRaw) {
      const mapped = resolvePostExStatus(currentRaw);
      updates.push({ status: mapped ?? "in_transit", statusKnown: mapped !== null,
        statusRaw: currentRaw, description: currentRaw, timestamp: new Date().toISOString() });
    }
    return updates;
  }

  /**
   * `GET /v1/get-all-order` — lists every order in a date range with its
   * current overall status, used to bulk-refresh many shipments in one call
   * instead of tracking each CN individually (mirrors Leopards'
   * `getLastStatusByDateRange`, used by the "Sync now" bulk action).
   * `orderStatusId: 0` means "all statuses" per the docs.
   *
   * The param is `orderStatusId` (lowercase `d`) and only `startDate`/
   * `endDate` are accepted — confirmed against PostEx's live API, whose
   * Spring Boot error trace names the missing param exactly. The previous
   * `orderStatusID` (capital ID) plus a redundant `fromDate`/`toDate` pair
   * always 400'd with "Required Integer parameter 'orderStatusId' is not
   * present", so every scheduled `courier-tracking-poll` run silently
   * failed this call.
   */
  async listOrders(fromDate: string, toDate: string): Promise<PostExOrderStatus[]> {
    const result = await this.getQuery<{
      statusCode: string | number;
      statusMessage?: string;
      dist?: PostExOrderListApiRow[];
      data?: PostExOrderListApiRow[];
    }>("/v1/get-all-order", {
      orderStatusId: "0",
      startDate: fromDate,
      endDate: toDate,
    });
    if (!isPostExSuccessStatusCode(result.statusCode)) {
      throw new Error(result.statusMessage || "PostEx order list failed.");
    }

    const orders = parsePostExOrderListEntries(result);

    const enriched: PostExOrderStatus[] = [];
    for (const order of orders) {
      if (order.statusKnown) {
        enriched.push(order);
        continue;
      }
      try {
        const history = await this.track(order.trackingNumber);
        const last = history.at(-1);
        if (last?.statusRaw) {
          enriched.push({
            ...order,
            statusRaw: last.statusRaw,
            status: last.status,
            statusKnown: last.statusKnown,
          });
        } else {
          enriched.push(order);
        }
      } catch {
        enriched.push(order);
      }
    }
    return enriched;
  }

  /** True query-string GET — plain `?key=value` params, no JSON body (the shape most PostEx GET endpoints actually use). */
  private async getQuery<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const query = new URLSearchParams(params);
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return this.request<T>(`${path}${suffix}`, { method: "GET" });
  }

  /**
   * `GET /v2/get-operational-city` — cities PostEx actually serves, used to
   * validate a shipping city before booking (mirrors Leopards' `findCityId`)
   * so a bad/unsupported city fails fast with a clear message instead of a
   * cryptic PostEx booking error.
   *
   * PostEx's docs list `operationalCityType=Delivery`, but many merchant
   * tokens return HTTP 400 for that filter. We therefore fetch the full list
   * (no filter) and apply Pickup/Delivery filtering locally when needed.
   */
  async getOperationalCities(type?: "Pickup" | "Delivery"): Promise<PostExOperationalCity[]> {
    const result = await this.getQuery<{
      statusCode: string;
      statusMessage?: string;
      dist?: { operationalCityName?: string; countryName?: string; isPickupCity?: boolean | string; isDeliveryCity?: boolean | string }[];
    }>("/v2/get-operational-city", {});
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to load PostEx operational cities.");
    }
    const allCities = (result.dist ?? []).map((c) => ({
      name: c.operationalCityName ?? "",
      countryName: c.countryName ?? "",
      isPickupCity: c.isPickupCity === true || c.isPickupCity === "true",
      isDeliveryCity: c.isDeliveryCity === true || c.isDeliveryCity === "true",
    }));
    if (type === "Pickup") {
      const pickup = allCities.filter((c) => c.isPickupCity);
      return pickup.length > 0 ? pickup : allCities;
    }
    if (type === "Delivery") {
      const delivery = allCities.filter((c) => c.isDeliveryCity);
      return delivery.length > 0 ? delivery : allCities;
    }
    return allCities;
  }

  /**
   * Best-effort fuzzy match of a free-text city name against PostEx's
   * delivery-serviceable operational cities, mirroring
   * `LeopardsClient.findCityId`. Returns the matched city name (PostEx books
   * by name, not by ID) or `null` if nothing matches.
   */
  async findOperationalCity(cityName: string): Promise<string | null> {
    const cities = await this.getOperationalCities("Delivery");
    const target = cityName.trim().toLowerCase();
    const exact = cities.find((c) => c.name.trim().toLowerCase() === target);
    if (exact) return exact.name;
    const partial = cities.find(
      (c) => c.name.trim().toLowerCase().includes(target) || target.includes(c.name.trim().toLowerCase()),
    );
    return partial?.name ?? null;
  }

  /** `GET /v1/get-merchant-address` — pickup/return warehouse addresses on file, for the account/settings view. */
  async getPickupAddresses(cityName?: string): Promise<PostExPickupAddress[]> {
    const result = await this.getQuery<{
      statusCode: string;
      statusMessage?: string;
      dist?: { phone1?: string; phone2?: string; contactPersonName?: string; cityName?: string; address?: string; addressCode?: string }[];
    }>("/v1/get-merchant-address", cityName ? { cityName } : {});
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to load PostEx pickup addresses.");
    }
    return (result.dist ?? []).map((a) => ({
      addressCode: a.addressCode ?? "",
      cityName: a.cityName ?? "",
      address: a.address ?? "",
      contactPersonName: a.contactPersonName ?? "",
      phone1: a.phone1 ?? "",
      phone2: a.phone2 ?? "",
    }));
  }

  /** `PUT /v1/cancel-order` — cancels a not-yet-delivered booking with PostEx. */
  async cancelOrder(trackingNumber: string): Promise<void> {
    const result = await this.request<{ statusCode: string; statusMessage?: string }>("/v1/cancel-order", {
      method: "PUT",
      body: { trackingNumber },
    });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "PostEx cancel failed.");
    }
  }

  /**
   * `GET /v1/payment-status/{trackingNumber}` — COD settlement status for
   * one order, for billing reconciliation (PostEx has no bulk equivalent of
   * Leopards' `getPaymentDetails`, so this is called per-CN).
   */
  async getPaymentStatus(trackingNumber: string): Promise<PostExPaymentStatus> {
    const result = await this.request<{
      statusCode: string;
      statusMessage?: string;
      dist?: {
        orderRefNumber?: string;
        trackingNumber?: string;
        settle?: boolean;
        settlementDate?: string;
        upfrontPaymentDate?: string;
        cprNumber_1?: string;
        reservePaymentDate?: string;
        cprNumber_2?: string;
      };
    }>(`/v1/payment-status/${encodeURIComponent(trackingNumber)}`, { method: "GET" });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to load PostEx payment status.");
    }
    const d = result.dist ?? {};
    return {
      orderRefNumber: d.orderRefNumber ?? "",
      trackingNumber: d.trackingNumber ?? trackingNumber,
      settled: d.settle === true,
      settlementDate: d.settlementDate || null,
      upfrontPaymentDate: d.upfrontPaymentDate || null,
      cprNumber1: d.cprNumber_1 || null,
      reservePaymentDate: d.reservePaymentDate || null,
      cprNumber2: d.cprNumber_2 || null,
    };
  }

  /**
   * `PUT /v2/save-shipper-advice` — instructs PostEx on a held/attempted
   * packet: `statusId` 1 = mark return requested, 2 = mark retry attempt.
   * PostEx's equivalent of Leopards' `updateShipperAdvice`.
   */
  async saveShipperAdvice(trackingNumber: string, statusId: PostExAdviceStatusId, remarks: string): Promise<void> {
    const result = await this.request<{ statusCode: string; statusMessage?: string }>("/v2/save-shipper-advice", {
      method: "PUT",
      body: { trackingNumber, statusId, remarks },
    });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to save PostEx shipper advice.");
    }
  }

  /** `GET /v1/get-shipper-advice/{trackingNumber}` — history of shipper-advice remarks already submitted for a CN. */
  async getShipperAdvice(trackingNumber: string): Promise<PostExShipperAdviceEntry[]> {
    const result = await this.request<{
      statusCode: string;
      statusMessage?: string;
      dist?: { trackingNumber?: string; trackingResponse?: { remarks?: string; remarksDate?: string; username?: string }[] }[];
    }>(`/v1/get-shipper-advice/${encodeURIComponent(trackingNumber)}`, { method: "GET" });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to load PostEx shipper advice.");
    }
    const entry = result.dist?.find((d) => d.trackingNumber === trackingNumber) ?? result.dist?.[0];
    return (entry?.trackingResponse ?? []).map((r) => ({
      remarks: r.remarks ?? "",
      remarksDate: r.remarksDate ?? "",
      username: r.username ?? "",
    }));
  }

  /**
   * `GET /v1/get-invoice?trackingNumbers=...` — the printable shipping
   * label/airway bill PDF for up to 10 CNs in one call (PostEx merges them
   * into a single PDF itself). Unlike Leopards' `bookPacket`, PostEx's
   * Order Creation API response carries no persistent label URL — the label
   * must be fetched on demand via this authenticated endpoint instead.
   */
  async getAirwayBillPdf(trackingNumbers: string[]): Promise<ArrayBuffer> {
    if (trackingNumbers.length === 0) throw new Error("At least one tracking number is required.");
    if (trackingNumbers.length > 10) throw new Error("PostEx generates an airway bill for at most 10 tracking numbers at a time.");
    const query = new URLSearchParams({ trackingNumbers: trackingNumbers.join(",") });
    return this.requestPdf(`/v1/get-invoice?${query.toString()}`, { method: "GET" });
  }

  /**
   * `POST /v2/generate-load-sheet` — bundles CNs into a printable pickup
   * manifest PDF. PostEx validates `pickupAddress` against the merchant
   * warehouse **address** string from get-merchant-address (not the numeric
   * `pickupAddressCode` used by create-order).
   */
  async generateLoadSheetPdf(trackingNumbers: string[], pickupAddressOverride?: string): Promise<ArrayBuffer> {
    if (trackingNumbers.length === 0) throw new Error("At least one tracking number is required.");

    const warehouse = await this.resolvePickupWarehouseRecord(pickupAddressOverride?.trim() || undefined);
    const candidates = buildPostExLoadSheetPickupAddressCandidates(warehouse);
    if (candidates.length === 0) {
      throw new Error(
        "PostEx pickup warehouse has no address on file. In PostEx Courier → Billing, confirm the warehouse street/label, then retry.",
      );
    }

    let lastMessage = "";
    for (const pickupAddress of candidates) {
      const response = await courierFetch("PostEx", `${POSTEX_BASE_URL}/v2/generate-load-sheet`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          token: this.token,
        },
        body: JSON.stringify({ trackingNumbers, pickupAddress }),
      });
      if (response.ok) {
        return response.arrayBuffer();
      }
      const detail = await response.text().catch(() => "");
      lastMessage = detail.slice(0, 300);
      try {
        const json = JSON.parse(detail) as { statusMessage?: string };
        if (json.statusMessage) lastMessage = json.statusMessage;
      } catch {
        // keep raw detail
      }
      const retryable =
        response.status === 400 && /invalid pickup address/i.test(lastMessage) && candidates.indexOf(pickupAddress) < candidates.length - 1;
      if (!retryable) {
        throw new Error(
          `PostEx load sheet failed (${response.status})${lastMessage ? `: ${lastMessage}` : ""}. Confirm pickup warehouse in Settings → Integrations → PostEx (warehouse label must match PostEx Courier → Billing).`,
        );
      }
    }

    throw new Error(
      `PostEx load sheet failed: ${lastMessage || "INVALID PICKUP ADDRESS"}. Confirm pickup warehouse in Settings → Integrations → PostEx (warehouse label must match PostEx Courier → Billing).`,
    );
  }

  /** `GET /v1/get-order-types` — the order types this PostEx account can book (Normal/Reverse/Replacement). */
  async getOrderTypes(): Promise<string[]> {
    const result = await this.getQuery<{ statusCode: string; statusMessage?: string; dist?: string[] }>(
      "/v1/get-order-types",
    );
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to load PostEx order types.");
    }
    return result.dist ?? [];
  }

  /**
   * `GET /v2/get-unbooked-orders` — orders PostEx has created but not yet
   * picked up, queried directly from PostEx rather than our own DB. Useful
   * as a reconciliation check: an order that shows here but has no matching
   * `shipments` row locally (or vice versa) means the two systems have
   * drifted, the same class of issue the Leopards orphaned-CN incident this
   * session diagnosed manually.
   */
  async getUnbookedOrders(fromDate: string, toDate: string, cityName?: string): Promise<PostExUnbookedOrder[]> {
    const result = await this.getQuery<{
      statusCode: string;
      statusMessage?: string;
      dist?: {
        trackingNumber?: string;
        orderRefNumber?: string;
        customerName?: string;
        customerPhone?: string;
        cityName?: string;
        invoicePayment?: number;
        transactionDate?: string;
      }[];
    }>("/v2/get-unbooked-orders", {
      startDate: fromDate,
      endDate: toDate,
      ...(cityName ? { cityName } : {}),
    });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to load PostEx un-booked orders.");
    }
    return (result.dist ?? []).map((d) => ({
      trackingNumber: d.trackingNumber ?? "",
      orderRefNumber: d.orderRefNumber ?? "",
      customerName: d.customerName ?? "",
      customerPhone: d.customerPhone ?? "",
      cityName: d.cityName ?? "",
      invoicePayment: d.invoicePayment ?? 0,
      transactionDate: d.transactionDate ?? "",
    }));
  }

  /** `POST /v2/create-merchant-address` — registers a new pickup/return warehouse address with PostEx. */
  async createPickupAddress(input: CreatePostExPickupAddressInput): Promise<void> {
    const result = await this.request<{ statusCode: string; statusMessage?: string }>("/v2/create-merchant-address", {
      method: "POST",
      body: {
        address: input.address,
        addressTypeId: input.addressTypeId,
        cityName: input.cityName,
        contactPersonName: input.contactPersonName,
        phone1: input.phone1,
        phone2: input.phone2,
        ...(input.phone3 ? { phone3: input.phone3 } : {}),
        ...(input.wareHouseManagerName ? { wareHouseManagerName: input.wareHouseManagerName } : {}),
      },
    });
    if (result.statusCode !== "200") {
      throw new Error(result.statusMessage || "Failed to create PostEx pickup address.");
    }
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

/**
 * Loads and decrypts the connected PostEx integration credentials (including
 * the optional webhook secret), or `null` if PostEx isn't connected.
 */
export async function getConnectedPostExCredentials(
  supabase: SupabaseClient,
): Promise<PostExCredentials | null> {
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
  return credentials;
}

/** Timing-safe comparison of PostEx webhook shared secret header. */
export function verifyPostExWebhookSecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
