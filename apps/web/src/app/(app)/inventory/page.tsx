import { Boxes } from "lucide-react";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import {
  InventoryTree,
  type LocationRow,
  type ProductGroup,
  type SizeLeaf,
} from "./inventory-tree";

export const metadata = { title: "Inventory" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 15;
const DEFAULT_REORDER_POINT = 10;

type StockFilter = "all" | "low" | "out";

interface VariantLeaf {
  variantId: string;
  productId: string;
  productTitle: string;
  imageUrl: string | null;
  vendor: string | null;
  color: string;
  size: string;
  sku: string | null;
  price: number;
  cost: number | null;
  available: number;
  committed: number;
  reorderPoint: number;
}

/**
 * Inventory (spec 6.4): a Product → Color → Size tree instead of one long
 * flat list, so a product with several colors/sizes collapses into one
 * header until expanded. Sorted by urgency (lowest available − reorder
 * point first) at the product level so the riskiest products surface first.
 */
export default async function InventoryPage({
  searchParams,
}: {
  searchParams: { q?: string; stock?: string; page?: string; expand?: string };
}) {
  const auth = await getCurrentProfile();
  if (!auth) return null;
  const canExport = can(auth.profile.role, "data.export");

  const supabase = createClient();

  const [{ data: locations }, { data: products }, { data: variants }, { data: levels }] =
    await Promise.all([
      supabase.from("locations").select("id, name, is_default").order("is_default", { ascending: false }),
      supabase
        .from("products")
        .select("id, title, vendor, image_url")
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

  const leaves: VariantLeaf[] = (variants ?? [])
    .filter((v) => v.product_id && productById.has(v.product_id))
    .map((variant) => {
      const product = productById.get(variant.product_id!)!;
      const variantLevels = levelsByVariant.get(variant.id) ?? [];
      const available = variantLevels.reduce((sum, l) => sum + (l.available ?? 0), 0);
      const committed = variantLevels.reduce((sum, l) => sum + (l.committed ?? 0), 0);
      const reorderPoint =
        variantLevels.length > 0
          ? Math.min(...variantLevels.map((l) => l.reorder_point ?? DEFAULT_REORDER_POINT))
          : DEFAULT_REORDER_POINT;
      return {
        variantId: variant.id,
        productId: product.id,
        productTitle: product.title ?? "Untitled product",
        imageUrl: product.image_url ?? null,
        vendor: product.vendor ?? null,
        color: variant.option1 ?? "Default",
        size: variant.option2 ?? (variant.sku ?? "Default"),
        sku: variant.sku,
        price: typeof variant.price === "number" ? variant.price : Number(variant.price ?? 0),
        cost: variant.cost === null ? null : typeof variant.cost === "number" ? variant.cost : Number(variant.cost),
        available,
        committed,
        reorderPoint,
      };
    });

  const q = (searchParams.q ?? "").trim().toLowerCase();
  const searched = q
    ? leaves.filter((leaf) =>
        [leaf.productTitle, leaf.sku, leaf.color, leaf.size, leaf.vendor]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(q)),
      )
    : leaves;

  const stockFilter: StockFilter = searchParams.stock === "low" || searchParams.stock === "out" ? searchParams.stock : "all";
  const visible = searched.filter((leaf) => {
    if (stockFilter === "out") return leaf.available <= 0;
    if (stockFilter === "low") return leaf.available > 0 && leaf.available <= leaf.reorderPoint;
    return true;
  });

  const productGroups = new Map<string, ProductGroup>();
  for (const leaf of visible) {
    let product = productGroups.get(leaf.productId);
    if (!product) {
      product = {
        productId: leaf.productId,
        productTitle: leaf.productTitle,
        imageUrl: leaf.imageUrl,
        vendor: leaf.vendor,
        colors: [],
        skuCount: 0,
        available: 0,
        committed: 0,
        urgency: Infinity,
      };
      productGroups.set(leaf.productId, product);
    }
    let color = product.colors.find((c) => c.color === leaf.color);
    if (!color) {
      color = { color: leaf.color, sizes: [], available: 0, committed: 0, urgency: Infinity };
      product.colors.push(color);
    }
    const sizeLeaf: SizeLeaf = {
      variantId: leaf.variantId,
      sizeLabel: leaf.size,
      sku: leaf.sku,
      price: leaf.price,
      cost: leaf.cost,
      available: leaf.available,
      committed: leaf.committed,
      reorderPoint: leaf.reorderPoint,
    };
    color.sizes.push(sizeLeaf);
    color.available += leaf.available;
    color.committed += leaf.committed;
    color.urgency = Math.min(color.urgency, leaf.available - leaf.reorderPoint);
    product.skuCount += 1;
    product.available += leaf.available;
    product.committed += leaf.committed;
    product.urgency = Math.min(product.urgency, leaf.available - leaf.reorderPoint);
  }

  const groups = Array.from(productGroups.values());
  for (const group of groups) {
    group.colors.sort((a, b) => a.urgency - b.urgency);
    for (const color of group.colors) {
      color.sizes.sort((a, b) => a.available - a.reorderPoint - (b.available - b.reorderPoint));
    }
  }
  groups.sort((a, b) => a.urgency - b.urgency);

  const page = Math.max(1, Number(searchParams.page) || 1);
  const total = groups.length;
  const pageGroups = groups.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const stats = {
    totalSkus: searched.length,
    totalAvailable: searched.reduce((sum, leaf) => sum + leaf.available, 0),
    lowStock: searched.filter((leaf) => leaf.available > 0 && leaf.available <= leaf.reorderPoint).length,
    outOfStock: searched.filter((leaf) => leaf.available <= 0).length,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory"
        description="Stock levels, reorder alerts and catalog items, grouped by product."
        icon={Boxes}
        accent="violet"
        actions={
          <>
            <Button asChild variant="outline">
              <a href="/inventory/live">Live Inventory</a>
            </Button>
            {canExport ? (
              <Button asChild variant="outline">
                <a href="/api/inventory/export">Export</a>
              </Button>
            ) : null}
          </>
        }
      />
      <InventoryTree
        groups={pageGroups as ProductGroup[]}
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
