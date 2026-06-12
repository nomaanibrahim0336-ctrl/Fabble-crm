import type { Courier } from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getConnectedLeopardsClient } from "./leopards";
import { getConnectedPostExClient } from "./postex";

export type BookableCourier = Extract<Courier, "leopards" | "postex">;

export interface CourierBookingRequest {
  consigneeName: string;
  consigneePhone: string;
  consigneeAddress: string;
  shippingCity: string;
  codAmount: number;
  weightGrams: number;
  pieces: number;
  orderRef: string;
}

export interface CourierBookingResult {
  cnNumber: string;
  labelUrl: string | null;
}

/** Thrown when the requested courier isn't connected. */
export class CourierUnavailableError extends Error {}

/** Thrown when a courier-specific city lookup fails to match the shipping city. */
export class UnknownCityError extends Error {}

const COURIER_DISPLAY_NAMES: Record<BookableCourier, string> = {
  leopards: "Leopards",
  postex: "PostEx",
};

/**
 * Books a shipment with the given courier (spec 5.5), abstracting over each
 * adapter's booking input shape: Leopards needs a numeric destination city
 * ID resolved via `findCityId`, while PostEx books directly against a
 * free-text city name.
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
    return postex.bookShipment({
      consigneeName: input.consigneeName,
      consigneePhone: input.consigneePhone,
      consigneeAddress: input.consigneeAddress,
      cityName: input.shippingCity,
      codAmount: input.codAmount,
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

  const cityId = await leopards.findCityId(input.shippingCity);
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
  });
}
