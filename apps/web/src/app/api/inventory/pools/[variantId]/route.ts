import { NextResponse } from "next/server";
import { INVENTORY_POOL_ACTIONS, type InventoryPoolAction, type InventoryPoolTransaction } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const HISTORY_PAGE_SIZE = 50;

interface VariantRow {
  id: string;
  product_id: string | null;
  sku: string | null;
  option1: string | null;
  option2: string | null;
  price: number | null;
}

interface ProductRow {
  id: string;
  title: string | null;
  product_type: string | null;
  image_url: string | null;
}

interface LevelRow {
  available: number;
  in_transit_qty: number;
  return_qty: number;
}

/**
 * GET /api/inventory/pools/:variantId — Live Inventory product detail (spec
 * section 3.2): current pool snapshot + paginated, filterable transaction
 * history.
 *
 * Query params: `from`, `to` (ISO dates), `action` (one of
 * INVENTORY_POOL_ACTIONS), `page` (1-based, 50/page).
 */
export async function GET(request: Request, { params }: { params: { variantId: string } }) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const actionFilter = searchParams.get("action");
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);

  const supabase = createClient();

  const { data: variant, error: variantError } = await supabase
    .from("variants")
    .select("id, product_id, sku, option1, option2, price")
    .eq("id", params.variantId)
    .maybeSingle<VariantRow>();
  if (variantError) return apiError(500, "DB_ERROR", variantError.message);
  if (!variant) return apiError(404, "NOT_FOUND", "Variant not found.");

  const { data: product } = variant.product_id
    ? await supabase
        .from("products")
        .select("id, title, product_type, image_url")
        .eq("id", variant.product_id)
        .maybeSingle<ProductRow>()
    : { data: null };

  const { data: levels } = await supabase
    .from("inventory_levels")
    .select("available, in_transit_qty, return_qty")
    .eq("variant_id", variant.id)
    .returns<LevelRow[]>();

  const snapshot = (levels ?? []).reduce(
    (acc, l) => ({
      warehouse_qty: acc.warehouse_qty + (l.available ?? 0),
      in_transit_qty: acc.in_transit_qty + (l.in_transit_qty ?? 0),
      return_qty: acc.return_qty + (l.return_qty ?? 0),
    }),
    { warehouse_qty: 0, in_transit_qty: 0, return_qty: 0 },
  );

  let historyQuery = supabase
    .from("inventory_pool_transactions")
    .select("*", { count: "exact" })
    .eq("variant_id", variant.id)
    .order("performed_at", { ascending: false });

  if (from) historyQuery = historyQuery.gte("performed_at", from);
  if (to) historyQuery = historyQuery.lte("performed_at", to);
  if (actionFilter && (INVENTORY_POOL_ACTIONS as readonly string[]).includes(actionFilter)) {
    historyQuery = historyQuery.eq("action", actionFilter as InventoryPoolAction);
  }

  const start = (page - 1) * HISTORY_PAGE_SIZE;
  const { data: history, count, error: historyError } = await historyQuery
    .range(start, start + HISTORY_PAGE_SIZE - 1)
    .returns<InventoryPoolTransaction[]>();
  if (historyError) return apiError(500, "DB_ERROR", historyError.message);

  return NextResponse.json({
    variant: {
      variant_id: variant.id,
      product_id: variant.product_id,
      sku: variant.sku,
      product_title: product?.title ?? "Untitled product",
      variant_label: [variant.option1, variant.option2].filter(Boolean).join(" / ") || (variant.sku ?? "Default"),
      category: product?.product_type ?? null,
      image_url: product?.image_url ?? null,
      price: variant.price ?? 0,
      ...snapshot,
      available_qty: snapshot.warehouse_qty + snapshot.return_qty,
    },
    history: history ?? [],
    historyTotal: count ?? 0,
    page,
    pageSize: HISTORY_PAGE_SIZE,
  });
}
