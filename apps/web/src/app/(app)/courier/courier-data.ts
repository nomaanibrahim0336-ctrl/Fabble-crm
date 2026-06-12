import { COURIER_LABELS, type Courier, type ShipmentStatus } from "@fabble/shared";

/** Shipment statuses that count as a final outcome for success/return rates. */
const TERMINAL_STATUSES: readonly ShipmentStatus[] = ["delivered", "returned", "lost"];

export interface CourierShipmentRow {
  courier: Courier;
  status: ShipmentStatus | null;
  created_at: string;
  delivered_at: string | null;
  shipping_city: string | null;
}

export interface CourierPerformanceRow {
  courier: Courier;
  courierLabel: string;
  city: string;
  total: number;
  delivered: number;
  returned: number;
  successRate: number | null;
  returnRate: number | null;
  avgDeliveryDays: number | null;
}

/**
 * Aggregates shipments into per-courier, per-city delivery performance (spec
 * 6.7): delivery success %, return %, and average days from booking to
 * delivery. Rates are computed against shipments that reached a terminal
 * status (`delivered`, `returned`, `lost`) — in-flight shipments are counted
 * toward `total` but excluded from the rate denominators.
 */
export function buildCourierPerformance(shipments: CourierShipmentRow[]): CourierPerformanceRow[] {
  interface Accumulator {
    courier: Courier;
    city: string;
    total: number;
    terminal: number;
    delivered: number;
    returned: number;
    deliveryDaysSum: number;
    deliveryDaysCount: number;
  }

  const byKey = new Map<string, Accumulator>();

  for (const shipment of shipments) {
    const city = shipment.shipping_city?.trim() || "Unknown";
    const key = `${shipment.courier}::${city}`;
    const acc = byKey.get(key) ?? {
      courier: shipment.courier,
      city,
      total: 0,
      terminal: 0,
      delivered: 0,
      returned: 0,
      deliveryDaysSum: 0,
      deliveryDaysCount: 0,
    };

    acc.total += 1;
    if (shipment.status && TERMINAL_STATUSES.includes(shipment.status)) {
      acc.terminal += 1;
      if (shipment.status === "delivered") {
        acc.delivered += 1;
        if (shipment.delivered_at) {
          const days =
            (new Date(shipment.delivered_at).getTime() - new Date(shipment.created_at).getTime()) /
            (1000 * 60 * 60 * 24);
          if (Number.isFinite(days) && days >= 0) {
            acc.deliveryDaysSum += days;
            acc.deliveryDaysCount += 1;
          }
        }
      } else if (shipment.status === "returned") {
        acc.returned += 1;
      }
    }

    byKey.set(key, acc);
  }

  return Array.from(byKey.values())
    .map((acc) => ({
      courier: acc.courier,
      courierLabel: COURIER_LABELS[acc.courier],
      city: acc.city,
      total: acc.total,
      delivered: acc.delivered,
      returned: acc.returned,
      successRate: acc.terminal > 0 ? (acc.delivered / acc.terminal) * 100 : null,
      returnRate: acc.terminal > 0 ? (acc.returned / acc.terminal) * 100 : null,
      avgDeliveryDays: acc.deliveryDaysCount > 0 ? acc.deliveryDaysSum / acc.deliveryDaysCount : null,
    }))
    .sort((a, b) => a.courierLabel.localeCompare(b.courierLabel) || b.total - a.total);
}
