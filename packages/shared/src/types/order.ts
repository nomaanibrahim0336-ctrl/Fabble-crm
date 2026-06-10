/** Order lifecycle status. */
export enum OrderStatus {
  New = "new",
  ConfirmationPending = "confirmation_pending",
  Confirmed = "confirmed",
  Packed = "packed",
  Booked = "booked",
  InTransit = "in_transit",
  Delivered = "delivered",
  ReturnedRTO = "returned_rto",
  Cancelled = "cancelled",
  Refunded = "refunded",
}

/** Payment method for an order. */
export enum PaymentMethod {
  CashOnDelivery = "cod",
  Prepaid = "prepaid",
}

export interface OrderLineItem {
  id: string;
  productId: string | null;
  variantId: string | null;
  sku: string | null;
  title: string;
  quantity: number;
  unitPrice: number;
}

export interface Order {
  id: string;
  /** External order number, e.g. Shopify order name like "#1024". */
  orderNumber: string;
  /** Source platform identifier (e.g. "shopify", "manual"). */
  source: string;
  externalId: string | null;
  customerId: string | null;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  currency: string;
  subtotal: number;
  shippingCost: number;
  discount: number;
  total: number;
  lineItems: OrderLineItem[];
  shippingAddress: Address | null;
  notes: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Address {
  name: string | null;
  phone: string | null;
  line1: string;
  line2: string | null;
  city: string;
  province: string | null;
  postalCode: string | null;
  country: string;
}
