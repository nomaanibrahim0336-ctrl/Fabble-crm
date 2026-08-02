import { NextResponse } from "next/server";
import { liveInventoryStatus, type LiveInventoryRow, type LiveInventorySummary, type LiveInventoryStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

interface ProductRow {
  id: string;
  title: string | null;
  product_type: string | null;
  image_url: string | null;
}

interface VariantRow {
  id: string;
  product_id: string | null;
  sku: string | null;
  option1: string | null;
  option2: string | null;
  price: number | null;
}

interface LevelRow {
  variant_id: string;
  available: number;
  in_transit_qty: number;
  return_qty: number;
}

function variantLabel(v: VariantRow): string {
  const parts = [v.option1, v.option2].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : (v.sku ?? "Default");
}

/**
 * GET /api/inventory/pools — Live Inventory grid (spec section 3.1).
 *
 * Query params: `q` (search product/SKU), `category`, `stock` (all|in_stock|
 * low_stock|out_of_stock), `page` (1-based, 50/page). Aggregates the 3 pools
 * across every location per variant. Returns `{ items, total, page,
 * pageSize, summary, categories }`.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q")?.trim().toLowerCase() ?? "";
  const category = searchParams.get("category")?.trim() ?? "";
  const stockFilter = (searchParams.get("stock") ?? "all") as LiveInventoryStatus | "all";
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);

  const supabase = createClient();
  const [{ data: products, error: productsError }, { data: variants, error: variantsError }, { data: levels, error: levelsError }] =
    await Promise.all([
      supabase.from("products").select("id, title, product_type, image_url").is("deleted_at", null),
      supabase.from("variants").select("id, product_id, sku, option1, option2, price").is("deleted_at", null),
      supabase.from("inventory_levels").select("variant_id, available, in_transit_qty, return_qty").returns<LevelRow[]>(),
    ]);
  if (productsError) return apiError(500, "DB_ERROR", productsError.message);
  if (variantsError) return apiError(500, "DB_ERROR", variantsError.message);
  if (levelsError) return apiError(500, "DB_ERROR", levelsError.message);

  const productById = new Map((products as ProductRow[] | null ?? []).map((p) => [p.id, p]));
  const levelsByVariant = new Map<string, LevelRow[]>();
  for (const level of levels ?? []) {
    const list = levelsByVariant.get(level.variant_id) ?? [];
    list.push(level);
    levelsByVariant.set(level.variant_id, list);
  }

  const categories = new Set<string>();
  let allRows: LiveInventoryRow[] = [];

  for (const variant of (variants as VariantRow[] | null) ?? []) {
    if (!variant.product_id) continue;
    const product = productById.get(variant.product_id);
    if (!product) continue;
    if (product.product_type) categories.add(product.product_type);

    const variantLevels = levelsByVariant.get(variant.id) ?? [];
    const warehouseQty = variantLevels.reduce((sum, l) => sum + (l.available ?? 0), 0);
    const inTransitQty = variantLevels.reduce((sum, l) => sum + (l.in_transit_qty ?? 0), 0);
    const returnQty = variantLevels.reduce((sum, l) => sum + (l.return_qty ?? 0), 0);

    allRows.push({
      variant_id: variant.id,
      product_id: variant.product_id,
      sku: variant.sku,
      product_title: product.title ?? "Untitled product",
      variant_label: variantLabel(variant),
      category: product.product_type,
      image_url: product.image_url,
      price: variant.price ?? 0,
      warehouse_qty: warehouseQty,
      in_transit_qty: inTransitQty,
      return_qty: returnQty,
      available_qty: warehouseQty + returnQty,
      status: liveInventoryStatus(warehouseQty),
    });
  }

  const summary: LiveInventorySummary = {
    total_products: new Set(allRows.map((r) => r.product_id)).size,
    warehouse_qty: allRows.reduce((sum, r) => sum + r.warehouse_qty, 0),
    in_transit_qty: allRows.reduce((sum, r) => sum + r.in_transit_qty, 0),
    return_qty: allRows.reduce((sum, r) => sum + r.return_qty, 0),
    available_qty: allRows.reduce((sum, r) => sum + r.available_qty, 0),
  };

  if (q) {
    allRows = allRows.filter(
      (r) => r.product_title.toLowerCase().includes(q) || (r.sku ?? "").toLowerCase().includes(q),
    );
  }
  if (category) {
    allRows = allRows.filter((r) => r.category === category);
  }
  if (stockFilter !== "all") {
    allRows = allRows.filter((r) => r.status === stockFilter);
  }

  allRows.sort((a, b) => a.product_title.localeCompare(b.product_title) || a.variant_label.localeCompare(b.variant_label));

  const total = allRows.length;
  const start = (page - 1) * PAGE_SIZE;
  const items = allRows.slice(start, start + PAGE_SIZE);

  return NextResponse.json({
    items,
    total,
    page,
    pageSize: PAGE_SIZE,
    summary,
    categories: Array.from(categories).sort(),
  });
}
