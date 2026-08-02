import { INVENTORY_POOL_ACTION_LABELS, LIVE_INVENTORY_STATUS_LABELS, liveInventoryStatus, type InventoryPoolAction, type InventoryPoolTransaction } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

interface ProductRow {
  id: string;
  title: string | null;
  product_type: string | null;
}

interface VariantRow {
  id: string;
  product_id: string | null;
  sku: string | null;
  option1: string | null;
  option2: string | null;
}

interface LevelRow {
  variant_id: string;
  available: number;
  in_transit_qty: number;
  return_qty: number;
}

/**
 * GET /api/inventory/pools/export — Live Inventory export (spec section
 * 3.3's "Export" quick action + 3.2's per-product history export).
 *
 * Without `variantId`: exports the full grid (one row per SKU). With
 * `variantId`: exports that variant's transaction history instead.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { searchParams } = new URL(request.url);
  const variantId = searchParams.get("variantId");
  const supabase = createClient();

  if (variantId) {
    const { data: history, error } = await supabase
      .from("inventory_pool_transactions")
      .select("*")
      .eq("variant_id", variantId)
      .order("performed_at", { ascending: false })
      .limit(5000)
      .returns<InventoryPoolTransaction[]>();
    if (error) return apiError(500, "DB_ERROR", error.message);

    const rows = (history ?? []).map((t) => ({
      date: new Date(t.performed_at).toLocaleString(),
      action: INVENTORY_POOL_ACTION_LABELS[t.action as InventoryPoolAction] ?? t.action,
      from: t.from_pool,
      to: t.to_pool,
      quantity: t.quantity,
      reference: t.reference_label,
      warehouse_after: t.new_available,
      in_transit_after: t.new_in_transit,
      return_after: t.new_return,
      notes: t.notes ?? "",
    }));

    const buffer = await buildXlsx("Transaction history", [
      { header: "Date & time", key: "date", width: 22 },
      { header: "Action", key: "action", width: 20 },
      { header: "From", key: "from", width: 12 },
      { header: "To", key: "to", width: 12 },
      { header: "Quantity", key: "quantity", width: 10 },
      { header: "Reference", key: "reference", width: 20 },
      { header: "Warehouse after", key: "warehouse_after", width: 16 },
      { header: "In-Transit after", key: "in_transit_after", width: 16 },
      { header: "Return after", key: "return_after", width: 14 },
      { header: "Notes", key: "notes", width: 30 },
    ], rows);

    return new Response(new Uint8Array(buffer), { headers: xlsxHeaders("inventory-history.xlsx") });
  }

  const [{ data: products, error: productsError }, { data: variants, error: variantsError }, { data: levels, error: levelsError }] =
    await Promise.all([
      supabase.from("products").select("id, title, product_type").is("deleted_at", null),
      supabase.from("variants").select("id, product_id, sku, option1, option2").is("deleted_at", null),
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

  const rows: Record<string, unknown>[] = [];
  for (const variant of (variants as VariantRow[] | null) ?? []) {
    if (!variant.product_id) continue;
    const product = productById.get(variant.product_id);
    if (!product) continue;
    const variantLevels = levelsByVariant.get(variant.id) ?? [];
    const warehouseQty = variantLevels.reduce((sum, l) => sum + (l.available ?? 0), 0);
    const inTransitQty = variantLevels.reduce((sum, l) => sum + (l.in_transit_qty ?? 0), 0);
    const returnQty = variantLevels.reduce((sum, l) => sum + (l.return_qty ?? 0), 0);
    rows.push({
      sku: variant.sku ?? "",
      product: product.title ?? "",
      variant: [variant.option1, variant.option2].filter(Boolean).join(" / "),
      category: product.product_type ?? "",
      warehouse: warehouseQty,
      in_transit: inTransitQty,
      return_qty: returnQty,
      available: warehouseQty + returnQty,
      status: LIVE_INVENTORY_STATUS_LABELS[liveInventoryStatus(warehouseQty)],
    });
  }

  const buffer = await buildXlsx("Live Inventory", [
    { header: "SKU", key: "sku", width: 16 },
    { header: "Product Name", key: "product", width: 28 },
    { header: "Variant", key: "variant", width: 18 },
    { header: "Category", key: "category", width: 16 },
    { header: "Warehouse QTY", key: "warehouse", width: 14 },
    { header: "In-Transit QTY", key: "in_transit", width: 14 },
    { header: "Return QTY", key: "return_qty", width: 12 },
    { header: "Available QTY", key: "available", width: 14 },
    { header: "Status", key: "status", width: 14 },
  ], rows);

  return new Response(new Uint8Array(buffer), { headers: xlsxHeaders("live-inventory.xlsx") });
}
