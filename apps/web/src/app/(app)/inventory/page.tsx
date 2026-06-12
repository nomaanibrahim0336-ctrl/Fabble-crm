import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { InventoryMatrix, type InventoryLevelRow, type LocationRow, type ProductRow, type VariantRow } from "./inventory-matrix";

export const metadata = { title: "Inventory" };
export const dynamic = "force-dynamic";

/**
 * Inventory matrix (spec 6.4): product → variants grid showing
 * available/committed stock per location, with an adjust-stock action and a
 * low-stock alert list.
 */
export default async function InventoryPage() {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const supabase = createClient();

  const [{ data: locations }, { data: products }, { data: variants }, { data: levels }] =
    await Promise.all([
      supabase.from("locations").select("id, name, is_default").order("is_default", { ascending: false }),
      supabase.from("products").select("id, title, image_url").order("title", { ascending: true }),
      supabase
        .from("variants")
        .select("id, product_id, sku, option1, option2")
        .order("option1", { ascending: true }),
      supabase.from("inventory_levels").select("variant_id, location_id, available, committed, reorder_point"),
    ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory"
        description="Stock levels and low-stock alerts."
        actions={
          <Button asChild variant="outline">
            <a href="/api/inventory/export">Export</a>
          </Button>
        }
      />
      <InventoryMatrix
        locations={(locations ?? []) as LocationRow[]}
        products={(products ?? []) as ProductRow[]}
        variants={(variants ?? []) as VariantRow[]}
        levels={(levels ?? []) as InventoryLevelRow[]}
        canAdjust={can(auth.profile.role, "inventory.adjust")}
      />
    </div>
  );
}
