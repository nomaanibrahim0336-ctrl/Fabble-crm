"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

interface City {
  id: string;
  name: string;
}

interface Tariff {
  shipmentCharges: string;
  cashHandling: string;
  insuranceCharges: string;
  gstAmount: string;
  fuelSurchargeAmount: string;
}

/** "Rate Calculator" tab: quotes Leopards freight charges for a hypothetical shipment, without booking it. */
export function RateCalculatorPanel() {
  const [cities, setCities] = React.useState<City[] | null>(null);
  const [weightGrams, setWeightGrams] = React.useState("1000");
  const [originCityId, setOriginCityId] = React.useState("");
  const [destinationCityId, setDestinationCityId] = React.useState("");
  const [codAmount, setCodAmount] = React.useState("0");
  const [tariff, setTariff] = React.useState<Tariff | null>(null);
  const [loadingCities, setLoadingCities] = React.useState(true);
  const [calculating, setCalculating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/courier/cities");
        const payload = (await response.json().catch(() => null)) as
          | { cities?: City[]; error?: { message?: string } }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          setError(payload?.error?.message ?? `Request failed (${response.status}).`);
          return;
        }
        const list = payload?.cities ?? [];
        setCities(list);
        const first = list[0];
        if (first) {
          setOriginCityId((prev) => prev || first.id);
          setDestinationCityId((prev) => prev || first.id);
        }
      } catch {
        if (!cancelled) setError("Network error — please try again.");
      } finally {
        if (!cancelled) setLoadingCities(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function calculate() {
    setError(null);
    setTariff(null);
    if (!originCityId || !destinationCityId) {
      setError("Choose an origin and destination city.");
      return;
    }
    const weight = Number(weightGrams);
    if (!Number.isFinite(weight) || weight <= 0) {
      setError("Weight must be a positive number of grams.");
      return;
    }
    setCalculating(true);
    try {
      const params = new URLSearchParams({
        weight_grams: String(weight),
        origin_city: originCityId,
        destination_city: destinationCityId,
        cod_amount: codAmount || "0",
      });
      const response = await fetch(`/api/courier/rate-calculator?${params.toString()}`);
      const payload = (await response.json().catch(() => null)) as
        | { tariff?: Tariff; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setTariff(payload?.tariff ?? null);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setCalculating(false);
    }
  }

  const total = tariff
    ? (
        Number(tariff.shipmentCharges) +
        Number(tariff.cashHandling) +
        Number(tariff.insuranceCharges) +
        Number(tariff.gstAmount) +
        Number(tariff.fuelSurchargeAmount)
      ).toFixed(2)
    : null;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Estimate Leopards&apos; freight charges for a shipment before booking it. PostEx does not expose a public rate
        API — use PostEx&apos;s portal or your account manager for PostEx quotes.
      </p>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="rc-weight">
            Weight (grams)
          </label>
          <Input
            id="rc-weight"
            type="number"
            min="1"
            value={weightGrams}
            onChange={(e) => setWeightGrams(e.target.value)}
            className="w-32"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="rc-origin">
            Origin city
          </label>
          <Select
            id="rc-origin"
            value={originCityId}
            onChange={(e) => setOriginCityId(e.target.value)}
            disabled={loadingCities}
          >
            {(cities ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="rc-destination">
            Destination city
          </label>
          <Select
            id="rc-destination"
            value={destinationCityId}
            onChange={(e) => setDestinationCityId(e.target.value)}
            disabled={loadingCities}
          >
            {(cities ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="rc-cod">
            COD amount
          </label>
          <Input
            id="rc-cod"
            type="number"
            min="0"
            value={codAmount}
            onChange={(e) => setCodAmount(e.target.value)}
            className="w-32"
          />
        </div>
        <Button type="button" size="sm" disabled={calculating || loadingCities} onClick={calculate}>
          {calculating ? "Calculating…" : "Calculate"}
        </Button>
      </div>

      {tariff && (
        <div className="max-w-sm rounded-md border p-4 text-sm">
          <div className="flex justify-between py-1">
            <span className="text-muted-foreground">Shipment charges</span>
            <span>Rs {tariff.shipmentCharges}</span>
          </div>
          <div className="flex justify-between py-1">
            <span className="text-muted-foreground">Cash handling</span>
            <span>Rs {tariff.cashHandling}</span>
          </div>
          <div className="flex justify-between py-1">
            <span className="text-muted-foreground">Insurance</span>
            <span>Rs {tariff.insuranceCharges}</span>
          </div>
          <div className="flex justify-between py-1">
            <span className="text-muted-foreground">GST</span>
            <span>Rs {tariff.gstAmount}</span>
          </div>
          <div className="flex justify-between py-1">
            <span className="text-muted-foreground">Fuel surcharge</span>
            <span>Rs {tariff.fuelSurchargeAmount}</span>
          </div>
          <div className="flex justify-between border-t py-1 pt-2 font-medium">
            <span>Total</span>
            <span>Rs {total}</span>
          </div>
        </div>
      )}
    </div>
  );
}
