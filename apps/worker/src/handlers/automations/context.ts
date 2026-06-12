import type { SupabaseClient } from "@supabase/supabase-js";
import type { AutomationContext, AutomationTrigger } from "@fabble/shared";

interface OrderRow {
  id: string;
  order_number: string | null;
  status: string;
  channel: string;
  payment_method: string | null;
  total: number | null;
  shipping_city: string | null;
  customer_id: string | null;
  customers: { id: string; full_name: string | null; phone: string | null; tags: string[] | null } | { id: string; full_name: string | null; phone: string | null; tags: string[] | null }[] | null;
}

interface ShipmentRow {
  courier: string;
  cn_number: string | null;
  status: string | null;
}

interface CheckoutRow {
  id: string;
  email: string | null;
  phone: string | null;
  total: number | null;
  abandoned_checkout_url: string | null;
  customer_id: string | null;
  customers: { id: string; full_name: string | null; phone: string | null } | { id: string; full_name: string | null; phone: string | null }[] | null;
}

/**
 * Builds the {@link AutomationContext} for `order.*`, `shipment.*` and
 * `cart.abandoned` triggers. For `cart.abandoned`, `entityId` is a
 * `checkouts.id` (spec 5.6 #3 / 6.8 recipe 7); returns `null` if the checkout
 * has no phone, since `send_wa_template` requires one.
 */
export async function loadAutomationContext(
  supabase: SupabaseClient,
  trigger: AutomationTrigger,
  entityId: string,
): Promise<AutomationContext | null> {
  if (trigger === "cart.abandoned") {
    const { data: checkout, error } = await supabase
      .from("checkouts")
      .select("id, email, phone, total, abandoned_checkout_url, customer_id, customers(id, full_name, phone)")
      .eq("id", entityId)
      .maybeSingle<CheckoutRow>();
    if (error) throw new Error(error.message);
    if (!checkout) return null;

    const customer = Array.isArray(checkout.customers) ? checkout.customers[0] ?? null : checkout.customers;
    const phone = checkout.phone ?? customer?.phone ?? null;
    if (!phone) return null;

    return {
      checkout_id: checkout.id,
      customer_id: customer?.id ?? checkout.customer_id ?? null,
      customer_name: customer?.full_name ?? null,
      phone,
      email: checkout.email,
      total: checkout.total,
      checkout_url: checkout.abandoned_checkout_url,
    };
  }

  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_number, status, channel, payment_method, total, shipping_city, customer_id, customers(id, full_name, phone, tags)",
    )
    .eq("id", entityId)
    .maybeSingle<OrderRow>();
  if (error) throw new Error(error.message);
  if (!order) return null;

  const customer = Array.isArray(order.customers) ? order.customers[0] ?? null : order.customers;

  let shipment: ShipmentRow | null = null;
  if (trigger.startsWith("shipment.")) {
    const { data, error: shipmentError } = await supabase
      .from("shipments")
      .select("courier, cn_number, status")
      .eq("order_id", entityId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<ShipmentRow>();
    if (shipmentError) throw new Error(shipmentError.message);
    shipment = data ?? null;
  }

  return {
    order_id: order.id,
    order_number: order.order_number,
    status: order.status,
    channel: order.channel,
    payment_method: order.payment_method,
    total: order.total,
    shipping_city: order.shipping_city,
    customer_id: customer?.id ?? null,
    customer_name: customer?.full_name ?? null,
    phone: customer?.phone ?? null,
    cn_number: shipment?.cn_number ?? null,
    courier: shipment?.courier ?? null,
    tracking_url: null,
  };
}
