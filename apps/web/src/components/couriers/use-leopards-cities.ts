"use client";

import * as React from "react";

export interface LeopardsCity {
  id: string;
  name: string;
  shipmentTypes: string[];
  allowAsOrigin: boolean;
  allowAsDestination: boolean;
}

/**
 * Fetches Leopards' city list (lazily, once `enabled` is true) for use in
 * the "Book courier" dialog's destination-city dropdown. Filtered to
 * `allowAsDestination` cities so a booking can't be attempted against a
 * city Leopards doesn't actually deliver to — falls back to the unfiltered
 * list if that filter would leave nothing (defensive, in case the flag is
 * ever absent for an account).
 */
export function useLeopardsCities(enabled: boolean) {
  const [cities, setCities] = React.useState<LeopardsCity[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!enabled || cities) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/courier/cities");
        const payload = (await response.json().catch(() => null)) as
          | { cities?: LeopardsCity[]; error?: { message?: string } }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          setError(payload?.error?.message ?? "Failed to load the Leopards city list.");
          return;
        }
        const all = payload?.cities ?? [];
        const destinations = all.filter((c) => c.allowAsDestination);
        setCities(destinations.length > 0 ? destinations : all);
      } catch {
        if (!cancelled) setError("Network error — please try again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, cities]);

  return { cities, error };
}

/** Best-effort match of an order's free-text shipping city against Leopards' city list, for defaulting the picker. */
export function matchLeopardsCityId(cities: LeopardsCity[] | null, shippingCity: string | null | undefined): string {
  if (!cities || !shippingCity) return "";
  const needle = shippingCity.trim().toLowerCase();
  if (!needle) return "";
  const exact = cities.find((c) => c.name.trim().toLowerCase() === needle);
  if (exact) return exact.id;
  const partial = cities.find((c) => {
    const name = c.name.trim().toLowerCase();
    return name.length > 0 && (name.includes(needle) || needle.includes(name));
  });
  return partial?.id ?? "";
}

/** Fetches PostEx's order types (lazily, once `enabled` is true) for the "Book courier" dialog's order-type picker. */
export function usePostExOrderTypes(enabled: boolean) {
  const [types, setTypes] = React.useState<string[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!enabled || types) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/courier/order-types");
        const payload = (await response.json().catch(() => null)) as
          | { types?: string[]; error?: { message?: string } }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          setError(payload?.error?.message ?? "Failed to load PostEx order types.");
          return;
        }
        setTypes(payload?.types ?? []);
      } catch {
        if (!cancelled) setError("Network error — please try again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, types]);

  return { types, error };
}

export interface PostExOperationalCity {
  name: string;
  isPickupCity: boolean;
  isDeliveryCity: boolean;
}

/** Fetches PostEx delivery cities for the book-courier destination picker. */
export function usePostExOperationalCities(enabled: boolean) {
  const [cities, setCities] = React.useState<PostExOperationalCity[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!enabled || cities) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/courier/postex/operational-cities");
        const payload = (await response.json().catch(() => null)) as
          | { cities?: PostExOperationalCity[]; error?: { message?: string } }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          setError(payload?.error?.message ?? "Failed to load PostEx cities.");
          return;
        }
        setCities(payload?.cities ?? []);
      } catch {
        if (!cancelled) setError("Network error — please try again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, cities]);

  return { cities, error };
}

/** Best-effort match of an order's shipping city against PostEx's city list. */
export function matchPostExCityName(
  cities: PostExOperationalCity[] | null,
  shippingCity: string | null | undefined,
): string {
  if (!cities || !shippingCity) return "";
  const needle = shippingCity.trim().toLowerCase();
  if (!needle) return "";
  const exact = cities.find((c) => c.name.trim().toLowerCase() === needle);
  if (exact) return exact.name;
  const partial = cities.find((c) => {
    const name = c.name.trim().toLowerCase();
    return name.length > 0 && (name.includes(needle) || needle.includes(name));
  });
  return partial?.name ?? "";
}
