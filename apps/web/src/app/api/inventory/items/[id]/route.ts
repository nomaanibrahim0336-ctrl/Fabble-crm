import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

interface VariantRow {
  id: string;
  product_id: string | null;
  deleted_at: string | null;
}

/**
 * PATCH /api/inventory/items/:id — edit a catalog item (Inventory CRUD).
 *
 * `:id` is a variant id. Product-level fields (title, status, product_type,
 * vendor, image_url) and variant-level fields (sku, option1, option2, price,
 * cost, barcode) are both accepted in one call since the Inventory list is
 * flattened to one row per variant. `reorder_point` updates every existing
 * `inventory_levels` row for the variant.
 */
export async function PATCH(request: Request, { params }: RouteContext) {
  const check = await requireRole("products.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return apiError(400, "INVALID_BODY", "Request body must be JSON.");

  const supabase = createClient();
  const { data: variant, error: loadError } = await supabase
    .from("variants")
    .select("id, product_id, deleted_at")
    .eq("id", params.id)
    .maybeSingle<VariantRow>();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!variant || variant.deleted_at) return apiError(404, "NOT_FOUND", "Item not found.");

  const productFields = ["title", "status", "product_type", "vendor", "image_url"] as const;
  const productUpdate: Record<string, unknown> = {};
  for (const field of productFields) {
    if (field in body) {
      const value = body[field];
      if (value !== null && typeof value !== "string") {
        return apiError(400, "INVALID_BODY", `'${field}' must be a string or null.`);
      }
      productUpdate[field] = value;
    }
  }

  const variantStringFields = ["sku", "option1", "option2", "barcode"] as const;
  const variantUpdate: Record<string, unknown> = {};
  for (const field of variantStringFields) {
    if (field in body) {
      const value = body[field];
      if (value !== null && typeof value !== "string") {
        return apiError(400, "INVALID_BODY", `'${field}' must be a string or null.`);
      }
      variantUpdate[field] = value;
    }
  }
  if ("price" in body) {
    if (typeof body.price !== "number" || body.price < 0) {
      return apiError(400, "INVALID_BODY", "'price' must be a non-negative number.");
    }
    variantUpdate.price = body.price;
  }
  if ("cost" in body) {
    if (body.cost !== null && (typeof body.cost !== "number" || body.cost < 0)) {
      return apiError(400, "INVALID_BODY", "'cost' must be a non-negative number or null.");
    }
    variantUpdate.cost = body.cost;
  }

  let reorderPoint: number | null | undefined;
  if ("reorder_point" in body) {
    if (body.reorder_point !== null) {
      if (typeof body.reorder_point !== "number" || !Number.isInteger(body.reorder_point) || body.reorder_point < 0) {
        return apiError(400, "INVALID_BODY", "'reorder_point' must be a non-negative whole number or null.");
      }
    }
    reorderPoint = body.reorder_point as number | null;
  }

  if (
    Object.keys(productUpdate).length === 0 &&
    Object.keys(variantUpdate).length === 0 &&
    reorderPoint === undefined
  ) {
    return apiError(400, "INVALID_BODY", "No editable fields provided.");
  }

  if (Object.keys(productUpdate).length > 0 && variant.product_id) {
    const { error } = await supabase.from("products").update(productUpdate).eq("id", variant.product_id);
    if (error) return apiError(500, "DB_ERROR", error.message);
  }

  if (Object.keys(variantUpdate).length > 0) {
    const { error } = await supabase.from("variants").update(variantUpdate).eq("id", variant.id);
    if (error) return apiError(500, "DB_ERROR", error.message);
  }

  if (reorderPoint !== undefined) {
    const { error } = await supabase
      .from("inventory_levels")
      .update({ reorder_point: reorderPoint })
      .eq("variant_id", variant.id);
    if (error) return apiError(500, "DB_ERROR", error.message);
  }

  return NextResponse.json({ ok: true });
}

/**
 * DELETE /api/inventory/items/:id — soft-delete a catalog item (owner-only).
 *
 * Soft-deletes the variant; if it was the product's last remaining variant,
 * the product is soft-deleted too. Stock/movement history is kept for audit.
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("products.delete");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: variant, error: loadError } = await supabase
    .from("variants")
    .select("id, product_id, deleted_at")
    .eq("id", params.id)
    .maybeSingle<VariantRow>();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!variant) return apiError(404, "NOT_FOUND", "Item not found.");
  if (variant.deleted_at) return apiError(409, "ALREADY_DELETED", "This item has already been deleted.");

  const now = new Date().toISOString();
  const { error: deleteError } = await supabase.from("variants").update({ deleted_at: now }).eq("id", variant.id);
  if (deleteError) return apiError(500, "DB_ERROR", deleteError.message);

  if (variant.product_id) {
    const { count } = await supabase
      .from("variants")
      .select("id", { count: "exact", head: true })
      .eq("product_id", variant.product_id)
      .is("deleted_at", null);
    if (!count) {
      await supabase.from("products").update({ deleted_at: now }).eq("id", variant.product_id);
    }
  }

  return NextResponse.json({ ok: true });
}
