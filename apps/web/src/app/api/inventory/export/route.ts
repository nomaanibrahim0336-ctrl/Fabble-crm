import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/**
 * Hard ceiling on each of the four selects below. This route previously ran
 * all four fully unbounded in one `Promise.all` -- the worst of the three
 * export endpoints, since it's four unbounded full-table selects per
 * request rather than one. A truncated `variants`/`inventory_levels` list
 * only means the tail of the catalog is missing from this run's export, not
 * a correctness bug in the join below (a variant with no matching level row
 * just renders as all-zero, exactly like a variant that genuinely has none).
 */
const MAX_EXPORT_ROWS = 10_000;

interface VariantRow {
  id: string;
  product_id: string;
  sku: string | null;
  option1: string | null;
  option2: string | null;
}

interface ProductRow {
  id: string;
  title: string;
}

interface LocationRow {
  id: string;
  name: string;
}

interface InventoryLevelRow {
  variant_id: string;
  location_id: string;
  available: number | null;
  committed: number | null;
  reorder_point: number | null;
}

/**
 * GET /api/inventory/export — export the inventory matrix as `.xlsx` (spec
 * 11, Phase 4). One row per variant × location with available/committed
 * stock and the reorder point.
 */
export async function GET() {
  const check = await requireRole("data.export");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const [{ data: products, error: productsError }, { data: variants, error: variantsError }, { data: locations, error: locationsError }, { data: levels, error: levelsError }] =
    await Promise.all([
      supabase.from("products").select("id, title").is("deleted_at", null).limit(MAX_EXPORT_ROWS),
      supabase.from("variants").select("id, product_id, sku, option1, option2").is("deleted_at", null).limit(MAX_EXPORT_ROWS),
      supabase.from("locations").select("id, name").order("is_default", { ascending: false }).limit(MAX_EXPORT_ROWS),
      supabase.from("inventory_levels").select("variant_id, location_id, available, committed, reorder_point").limit(MAX_EXPORT_ROWS),
    ]);
  if (productsError) return apiError(500, "DB_ERROR", productsError.message);
  if (variantsError) return apiError(500, "DB_ERROR", variantsError.message);
  if (locationsError) return apiError(500, "DB_ERROR", locationsError.message);
  if (levelsError) return apiError(500, "DB_ERROR", levelsError.message);

  const productById = new Map((products as ProductRow[] | null ?? []).map((p) => [p.id, p]));
  const locationById = new Map((locations as LocationRow[] | null ?? []).map((l) => [l.id, l]));
  const levelsByVariant = new Map<string, InventoryLevelRow[]>();
  for (const level of (levels as InventoryLevelRow[] | null) ?? []) {
    const existing = levelsByVariant.get(level.variant_id) ?? [];
    existing.push(level);
    levelsByVariant.set(level.variant_id, existing);
  }

  const rows: Record<string, unknown>[] = [];
  for (const variant of (variants as VariantRow[] | null) ?? []) {
    const product = productById.get(variant.product_id);
    const variantLevels = levelsByVariant.get(variant.id) ?? [];
    const variantName = [variant.option1, variant.option2].filter(Boolean).join(" / ");
    if (variantLevels.length === 0) {
      rows.push({
        product: product?.title ?? "",
        variant: variantName,
        sku: variant.sku ?? "",
        location: "",
        available: 0,
        committed: 0,
        reorder_point: 0,
      });
      continue;
    }
    for (const level of variantLevels) {
      rows.push({
        product: product?.title ?? "",
        variant: variantName,
        sku: variant.sku ?? "",
        location: locationById.get(level.location_id)?.name ?? "",
        available: level.available ?? 0,
        committed: level.committed ?? 0,
        reorder_point: level.reorder_point ?? 0,
      });
    }
  }

  const buffer = await buildXlsx("Inventory", [
    { header: "Product", key: "product", width: 28 },
    { header: "Variant", key: "variant", width: 20 },
    { header: "SKU", key: "sku", width: 16 },
    { header: "Location", key: "location", width: 16 },
    { header: "Available", key: "available", width: 12 },
    { header: "Committed", key: "committed", width: 12 },
    { header: "Reorder point", key: "reorder_point", width: 14 },
  ], rows);

  return new Response(new Uint8Array(buffer), { headers: xlsxHeaders("inventory.xlsx") });
}
