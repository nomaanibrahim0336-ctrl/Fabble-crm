import { redirect } from "next/navigation";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { NewOrderForm, type VariantOption } from "./new-order-form";

export const metadata = { title: "New order" };
export const dynamic = "force-dynamic";

/**
 * Manual order creation (spec 6.2): phone-first form for DM/call sales.
 * Pulls the variant catalogue with live stock at the default location so
 * staff can see availability while picking items.
 */
export default async function NewOrderPage() {
  const auth = await getCurrentProfile();
  if (!auth) return null;
  if (!can(auth.profile.role, "orders.write")) redirect("/orders");

  const supabase = createClient();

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
      <PageHeader title="New order" description="Log a manual order from a DM, call or WhatsApp chat." />
      <NewOrderForm variants={variantOptions} />
    </div>
  );
}
