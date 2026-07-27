import type { Courier } from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getConnectedLeopardsClient } from "./leopards";
import { getConnectedPostExClient, type PostExOrderType } from "./postex";
import { getConnectedTCSClient } from "./tcs";
import { getConnectedTraxClient } from "./trax";

export type BookableCourier = Extract<Courier, "leopards" | "postex" | "tcs" | "trax">;

export interface CourierBookingRequest {
  consigneeName: string;
  consigneePhone: string;
  consigneeAddress: string;
  shippingCity: string;
  codAmount: number;
  weightGrams: number;
  pieces: number;
  orderRef: string;
  /** Leopards-only: a city ID picked from the courier's own city list, bypassing the fuzzy `findCityId` match. */
  destinationCityId?: string;
  /** PostEx-only: defaults to "Normal" (a standard forward delivery) when omitted. */
  postexOrderType?: PostExOrderType;
  /** PostEx-only: operational city name from the picker; bypasses fuzzy match on `shippingCity`. */
  postexCityName?: string;
}

export interface CourierBookingResult {
  cnNumber: string;
  labelUrl: string | null;
}

/** Thrown when the requested courier isn't connected. */
export class CourierUnavailableError extends Error {}

/** Thrown when a courier-specific city lookup fails to match the shipping city. */
export class UnknownCityError extends Error {}

export const COURIER_DISPLAY_NAMES: Record<BookableCourier, string> = {
  leopards: "Leopards",
  postex: "PostEx",
  tcs: "TCS",
  trax: "Trax",
};

/**
 * Books a shipment with the given courier (spec 5.5), abstracting over each
 * adapter's booking input shape: Leopards needs a numeric destination city
 * ID resolved via `findCityId`, while PostEx, TCS and Trax book directly
 * against a free-text city name.
 */
export async function bookCourierShipment(
  supabase: SupabaseClient,
  courier: BookableCourier,
  input: CourierBookingRequest,
): Promise<CourierBookingResult> {
  if (courier === "postex") {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) {
      throw new CourierUnavailableError(
        `${COURIER_DISPLAY_NAMES.postex} is not connected. Connect it in Settings → Integrations.`,
      );
    }
    // Validate the shipping city against PostEx's own operational-city list
    // before booking (mirrors the Leopards branch below) — PostEx books by
    // free-text city name with no ID indirection, but an unserviceable city
    // otherwise fails only after a live booking attempt with a much less
    // actionable error.
    let cityName = input.postexCityName?.trim();
    if (cityName) {
      const cities = await postex.getOperationalCities("Delivery");
      const allowed = cities.some((c) => c.name.trim().toLowerCase() === cityName!.toLowerCase());
      if (!allowed) {
        throw new UnknownCityError(`'${cityName}' is not a PostEx delivery city for this account.`);
      }
    } else {
      const matchedCity = await postex.findOperationalCity(input.shippingCity);
      if (!matchedCity) {
        throw new UnknownCityError(`Could not match shipping city '${input.shippingCity}' to a PostEx operational city.`);
      }
      cityName = matchedCity;
    }
    return postex.bookShipment({
      consigneeName: input.consigneeName,
      consigneePhone: input.consigneePhone,
      consigneeAddress: input.consigneeAddress,
      cityName,
      codAmount: input.codAmount,
      pieces: input.pieces,
      orderRef: input.orderRef,
      orderType: input.postexOrderType,
    });
  }

  if (courier === "tcs") {
    const tcs = await getConnectedTCSClient(supabase);
    if (!tcs) {
      throw new CourierUnavailableError(
        `${COURIER_DISPLAY_NAMES.tcs} is not connected. Connect it in Settings → Integrations.`,
      );
    }
    return tcs.bookShipment({
      consigneeName: input.consigneeName,
      consigneePhone: input.consigneePhone,
      consigneeAddress: input.consigneeAddress,
      cityName: input.shippingCity,
      codAmount: input.codAmount,
      weightGrams: input.weightGrams,
      pieces: input.pieces,
      orderRef: input.orderRef,
    });
  }

  if (courier === "trax") {
    const trax = await getConnectedTraxClient(supabase);
    if (!trax) {
      throw new CourierUnavailableError(
        `${COURIER_DISPLAY_NAMES.trax} is not connected. Connect it in Settings → Integrations.`,
      );
    }
    return trax.bookShipment({
      consigneeName: input.consigneeName,
      consigneePhone: input.consigneePhone,
      consigneeAddress: input.consigneeAddress,
      cityName: input.shippingCity,
      codAmount: input.codAmount,
      weightGrams: input.weightGrams,
      pieces: input.pieces,
      orderRef: input.orderRef,
    });
  }

  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    throw new CourierUnavailableError(
      `${COURIER_DISPLAY_NAMES.leopards} is not connected. Connect it in Settings → Integrations.`,
    );
  }

  // Resolve the destination city AND its own valid shipment-type list
  // together (see `LeopardsClient.findDestinationCity`) — a global/guessed
  // shipment_type value is what caused a real "Invalid Shipment Type"
  // booking error previously; each city has its own allowed values.
  let cityId = input.destinationCityId;
  let shipmentType: string | undefined;
  if (cityId) {
    const cities = await leopards.getCities();
    shipmentType = cities.find((c) => c.id === cityId)?.shipmentTypes[0];
  } else {
    const matched = await leopards.findDestinationCity(input.shippingCity);
    cityId = matched?.id ?? "";
    shipmentType = matched?.shipmentTypes[0];
  }
  if (!cityId) {
    throw new UnknownCityError(`Could not match shipping city '${input.shippingCity}' to a Leopards city.`);
  }

  return leopards.bookShipment({
    consigneeName: input.consigneeName,
    consigneePhone: input.consigneePhone,
    consigneeAddress: input.consigneeAddress,
    destinationCityId: cityId,
    codAmount: input.codAmount,
    weightGrams: input.weightGrams,
    pieces: input.pieces,
    orderRef: input.orderRef,
    shipmentType,
  });
}
