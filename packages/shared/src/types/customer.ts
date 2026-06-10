import type { Address } from "./order";

export interface Customer {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  /** Normalized E.164 phone used for WhatsApp matching. */
  whatsappPhone: string | null;
  defaultAddress: Address | null;
  city: string | null;
  totalOrders: number;
  totalSpent: number;
  /** Lifetime count of orders returned to origin. */
  rtoCount: number;
  tags: string[];
  notes: string | null;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  createdAt: string;
  updatedAt: string;
}
