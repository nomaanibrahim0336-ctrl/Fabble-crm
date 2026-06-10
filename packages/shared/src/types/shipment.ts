/** Courier shipment lifecycle status. */
export enum ShipmentStatus {
  Pending = "pending",
  Booked = "booked",
  PickedUp = "picked_up",
  InTransit = "in_transit",
  OutForDelivery = "out_for_delivery",
  Delivered = "delivered",
  FailedAttempt = "failed_attempt",
  ReturnInitiated = "return_initiated",
  Returned = "returned",
  Lost = "lost",
  Cancelled = "cancelled",
}

export interface Shipment {
  id: string;
  orderId: string;
  /** Courier identifier (e.g. "tcs", "leopards", "postex", "trax"). */
  courier: string;
  trackingNumber: string | null;
  status: ShipmentStatus;
  codAmount: number | null;
  lastEventAt: string | null;
  lastEventDescription: string | null;
  bookedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}
