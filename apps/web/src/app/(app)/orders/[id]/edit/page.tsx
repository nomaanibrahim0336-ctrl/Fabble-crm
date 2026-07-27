import { notFound, redirect } from "next/navigation";
import { can, formatPhoneLocalPK } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { EditOrderForm, type VariantOption } from "./edit-order-form";

export const metadata = { title: "Edit order" };
export const dynamic = "force-dynamic";

/** Statuses where the shipping address/notes/items can still be edited (must match the API route). */
const EDITABLE_STATUSES = new Set(["new", "confirming", "confirmed", "packed"]);

export default async function EditOrderPage({ params }: { params: { id: string } }) {
  const auth = await getCurrentProfile();
  if (!auth) return null;
  if (!can(auth.profile.role, "orders.write")) redirect(`/orders/${params.id}`);

  const supabase = createClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id, status, shipping_name, shipping_phone, shipping_address, shipping_city, internal_notes, shipping_fee, discount, deleted_at")
    .eq("id", params.id)
    .maybeSingle();
  if (!order || order.deleted_at) notFound();
  if (!EDITABLE_STATUSES.has(order.status)) redirect(`/orders/${params.id}`);

  const { data: existingItems } = await supabase
    .from("order_items")
    .select("variant_id, quantity, unit_price")
    .eq("order_id", order.id);

  const { data: defaultLocation } = await supabase
    .from("locations")
    .select("id")
    .eq("is_default", true)
    .maybeSingle<{ id: string }>();

  const [{ data: variants }, { data: levels }] = await Promise.all([
    supabase
      .from("variants")
      .select("id, sku, option1, option2, price, products(title)")
      .order("created_at", { ascending: false })
      .limit(500),
    defaultLocation
      ? supabase
          .from("inventory_levels")
          .select("variant_id, available")
          .eq("location_id", defaultLocation.id)
      : Promise.resolve({ data: [] as { variant_id: string; available: number }[] }),
  ]);

  const availableByVariant = new Map((levels ?? []).map((l) => [l.variant_id, l.available]));

  const variantOptions: VariantOption[] = (variants ?? []).map((v) => {
    const product = v.products as unknown as { title: string | null } | null;
    const optionParts = [v.option1, v.option2].filter(Boolean);
    return {
      id: v.id,
      productTitle: product?.title ?? null,
      variantLabel: optionParts.length > 0 ? optionParts.join(" / ") : null,
      sku: v.sku,
      price: typeof v.price === "number" ? v.price : Number(v.price ?? 0),
      available: availableByVariant.get(v.id) ?? 0,
    };
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Edit order" description="Update shipping details, items and pricing." />
      <EditOrderForm
        orderId={order.id}
        variants={variantOptions}
        initialItems={(existingItems ?? [])
          .filter((i) => i.variant_id)
          .map((i) => ({
            variantId: i.variant_id as string,
            quantity: String(i.quantity),
            unitPrice: String(Number(i.unit_price ?? 0)),
          }))}
        initialShippingName={order.shipping_name}
        initialShippingPhone={formatPhoneLocalPK(order.shipping_phone) ?? order.shipping_phone ?? ""}
        initialShippingAddress={order.shipping_address}
        initialShippingCity={order.shipping_city}
        initialNotes={order.internal_notes}
        initialShippingFee={Number(order.shipping_fee ?? 0)}
        initialDiscount={Number(order.discount ?? 0)}
      />
    </div>
  );
}
