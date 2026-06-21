import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/inventory/items — manually add a catalog item (Inventory CRUD).
 *
 * Creates a `products` row plus a single `variants` row with no Shopify IDs
 * (manually-managed, distinct from the Shopify-synced catalog) and an
 * initial `inventory_levels` row at the default location.
 */
export async function POST(request: Request) {
  const check = await requireRole("products.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return apiError(400, "INVALID_BODY", "Request body must be JSON.");

  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title) return apiError(400, "INVALID_BODY", "'title' is required.");

  const stringFields = ["product_type", "vendor", "image_url", "sku", "option1", "option2", "barcode"] as const;
  for (const field of stringFields) {
    if (field in body && body[field] !== null && typeof body[field] !== "string") {
      return apiError(400, "INVALID_BODY", `'${field}' must be a string or null.`);
    }
  }

  if (typeof body.price !== "number" || body.price < 0) {
    return apiError(400, "INVALID_BODY", "'price' must be a non-negative number.");
  }
  if ("cost" in body && body.cost !== null && (typeof body.cost !== "number" || body.cost < 0)) {
    return apiError(400, "INVALID_BODY", "'cost' must be a non-negative number or null.");
  }
  if ("reorder_point" in body && body.reorder_point !== null) {
    if (typeof body.reorder_point !== "number" || !Number.isInteger(body.reorder_point) || body.reorder_point < 0) {
      return apiError(400, "INVALID_BODY", "'reorder_point' must be a non-negative whole number or null.");
    }
  }
  if ("available" in body) {
    if (typeof body.available !== "number" || !Number.isInteger(body.available) || body.available < 0) {
      return apiError(400, "INVALID_BODY", "'available' must be a non-negative whole number.");
    }
  }

  const supabase = createClient();

  const { data: product, error: productError } = await supabase
    .from("products")
    .insert({
      title,
      status: typeof body.status === "string" ? body.status : "active",
      product_type: (body.product_type as string | undefined) ?? null,
      vendor: (body.vendor as string | undefined) ?? null,
      image_url: (body.image_url as string | undefined) ?? null,
    })
    .select("id")
    .single();
  if (productError) return apiError(500, "DB_ERROR", productError.message);

  const { data: variant, error: variantError } = await supabase
    .from("variants")
    .insert({
      product_id: product.id,
      sku: (body.sku as string | undefined) ?? null,
      option1: (body.option1 as string | undefined) ?? null,
      option2: (body.option2 as string | undefined) ?? null,
      price: body.price,
      cost: (body.cost as number | undefined) ?? null,
      barcode: (body.barcode as string | undefined) ?? null,
    })
    .select("id")
    .single();
  if (variantError) return apiError(500, "DB_ERROR", variantError.message);

  const { data: defaultLocation } = await supabase
    .from("locations")
    .select("id")
    .eq("is_default", true)
    .maybeSingle<{ id: string }>();

  if (defaultLocation) {
    const { error: levelError } = await supabase.from("inventory_levels").insert({
      variant_id: variant.id,
      location_id: defaultLocation.id,
      available: (body.available as number | undefined) ?? 0,
      reorder_point: (body.reorder_point as number | null | undefined) ?? 10,
    });
    if (levelError) return apiError(500, "DB_ERROR", levelError.message);
  }

  return NextResponse.json({ product_id: product.id, variant_id: variant.id }, { status: 201 });
}
