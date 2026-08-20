import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

interface ProductRow {
  id: string;
  deleted_at: string | null;
}

/**
 * DELETE /api/inventory/products/:id — soft-delete an entire product and
 * every one of its variants in one call (Inventory CRUD).
 *
 * The per-variant DELETE at /api/inventory/items/:id removes one size at a
 * time and only cascades to the product once every variant has been removed
 * individually — this is the bulk equivalent, for removing a whole
 * article/batch (every color and size at once) from one action instead of
 * one-by-one. Stock and movement history are kept for audit, same as the
 * single-item path.
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("products.delete");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: product, error: loadError } = await supabase
    .from("products")
    .select("id, deleted_at")
    .eq("id", params.id)
    .maybeSingle<ProductRow>();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!product) return apiError(404, "NOT_FOUND", "Product not found.");
  if (product.deleted_at) return apiError(409, "ALREADY_DELETED", "This product has already been deleted.");

  const now = new Date().toISOString();

  const { error: variantsError } = await supabase
    .from("variants")
    .update({ deleted_at: now })
    .eq("product_id", product.id)
    .is("deleted_at", null);
  if (variantsError) return apiError(500, "DB_ERROR", variantsError.message);

  const { error: productError } = await supabase.from("products").update({ deleted_at: now }).eq("id", product.id);
  if (productError) return apiError(500, "DB_ERROR", productError.message);

  return NextResponse.json({ ok: true });
}
