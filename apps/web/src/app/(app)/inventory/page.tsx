import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { InventoryTable, type InventoryItemRow, type LocationRow } from "./inventory-table";

export const metadata = { title: "Inventory" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;
const DEFAULT_REORDER_POINT = 10;

type StockFilter = "all" | "low" | "out";

/**
 * Inventory (spec 6.4): a flat, searchable, sortable table of every catalog
 * item with stock summed across locations, default-sorted by urgency
 * (lowest available − reorder point first) so the riskiest SKUs surface
 * immediately instead of being buried in a long per-product card list.
 */
export default async function InventoryPage({
  searchParams,
}: {
  searchParams: { q?: string; stock?: string; page?: string };
}) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const supabase = createClient();

  const [{ data: locations }, { data: products }, { data: variants }, { data: levels }] =
    await Promise.all([
      supabase.from("locations").select("id, name, is_default").order("is_default", { ascending: false }),
      supabase
        .from("products")
        .select("id, title, status, product_type, vendor, image_url")
        .is("deleted_at", null),
      supabase
        .from("variants")
        .select("id, product_id, sku, option1, option2, price, cost")
        .is("deleted_at", null),
      supabase.from("inventory_levels").select("variant_id, location_id, available, committed, reorder_point"),
    ]);

  const productById = new Map((products ?? []).map((p) => [p.id, p]));
  const levelsByVariant = new Map<string, { available: number; committed: number; reorder_point: number | null }[]>();
  for (const level of levels ?? []) {
    const list = levelsByVariant.get(level.variant_id) ?? [];
    list.push(level);
    levelsByVariant.set(level.variant_id, list);
  }

  const allRows: InventoryItemRow[] = (variants ?? []).map((variant) => {
    const product = variant.product_id ? productById.get(variant.product_id) : null;
    const variantLevels = levelsByVariant.get(variant.id) ?? [];
    const available = variantLevels.reduce((sum, l) => sum + (l.available ?? 0), 0);
    const committed = variantLevels.reduce((sum, l) => sum + (l.committed ?? 0), 0);
    const reorderPoint =
      variantLevels.length > 0
        ? Math.min(...variantLevels.map((l) => l.reorder_point ?? DEFAULT_REORDER_POINT))
        : DEFAULT_REORDER_POINT;
    return {
      variantId: variant.id,
      productId: variant.product_id,
      productTitle: product?.title ?? null,
      productStatus: product?.status ?? null,
      productType: product?.product_type ?? null,
      vendor: product?.vendor ?? null,
      imageUrl: product?.image_url ?? null,
      sku: variant.sku,
      option1: variant.option1,
      option2: variant.option2,
      price: typeof variant.price === "number" ? variant.price : Number(variant.price ?? 0),
      cost: variant.cost === null ? null : typeof variant.cost === "number" ? variant.cost : Number(variant.cost),
      available,
      committed,
      reorderPoint,
      locationsCount: variantLevels.length,
    };
  });

  const q = (searchParams.q ?? "").trim().toLowerCase();
  const searched = q
    ? allRows.filter((row) =>
        [row.productTitle, row.sku, row.option1, row.option2, row.vendor]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(q)),
      )
    : allRows;

  const stockFilter: StockFilter = searchParams.stock === "low" || searchParams.stock === "out" ? searchParams.stock : "all";
  const filtered = searched.filter((row) => {
    if (stockFilter === "out") return row.available <= 0;
    if (stockFilter === "low") return row.available > 0 && row.available <= row.reorderPoint;
    return true;
  });

  filtered.sort((a, b) => (a.available - a.reorderPoint) - (b.available - b.reorderPoint));

  const page = Math.max(1, Number(searchParams.page) || 1);
  const total = filtered.length;
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const stats = {
    totalSkus: searched.length,
    totalAvailable: searched.reduce((sum, row) => sum + row.available, 0),
    lowStock: searched.filter((row) => row.available > 0 && row.available <= row.reorderPoint).length,
    outOfStock: searched.filter((row) => row.available <= 0).length,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory"
        description="Stock levels, reorder alerts and catalog items."
        actions={
          <Button asChild variant="outline">
            <a href="/api/inventory/export">Export</a>
          </Button>
        }
      />
      <InventoryTable
        rows={pageRows}
        total={total}
        page={page}
        pageSize={PAGE_SIZE}
        stats={stats}
        filters={{ q: searchParams.q ?? "", stock: stockFilter }}
        locations={(locations ?? []) as LocationRow[]}
        canAdjust={can(auth.profile.role, "inventory.adjust")}
        canWrite={can(auth.profile.role, "products.write")}
        canDelete={can(auth.profile.role, "products.delete")}
      />
    </div>
  );
}
