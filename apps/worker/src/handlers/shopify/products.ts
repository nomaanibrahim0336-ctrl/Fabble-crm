import type { SupabaseClient } from "@supabase/supabase-js";

import { log, toIdString, toNumber, type ShopifyProductPayload } from "./util";

/** Handler for `products/create` and `products/update`. */
export async function upsertProductFromShopify(
  product: ShopifyProductPayload,
  supabase: SupabaseClient,
): Promise<void> {
  const shopifyProductId = toIdString(product.id);
  if (!shopifyProductId) {
    throw new Error("Shopify product payload missing id");
  }

  const { data, error } = await supabase
    .from("products")
    .upsert(
      {
        shopify_product_id: shopifyProductId,
        title: product.title ?? null,
        status: product.status ?? null,
        product_type: product.product_type ?? null,
        vendor: product.vendor ?? null,
        image_url: product.image?.src ?? null,
      },
      { onConflict: "shopify_product_id" },
    )
    .select("id")
    .single<{ id: string }>();
  if (error || !data) {
    throw new Error(`upsert product failed: ${error?.message ?? "no row returned"}`);
  }
  const productId = data.id;

  const variants = product.variants ?? [];
  for (const variant of variants) {
    const shopifyVariantId = toIdString(variant.id);
    if (!shopifyVariantId) continue;

    const { error: variantError } = await supabase.from("variants").upsert(
      {
        product_id: productId,
        shopify_variant_id: shopifyVariantId,
        sku: variant.sku ?? null,
        option1: variant.option1 ?? null,
        option2: variant.option2 ?? null,
        price: toNumber(variant.price),
        barcode: variant.barcode ?? null,
        shopify_inventory_item_id: toIdString(variant.inventory_item_id),
      },
      { onConflict: "shopify_variant_id" },
    );
    if (variantError) {
      throw new Error(`upsert variant failed: ${variantError.message}`);
    }
  }

  log("info", "product synced", {
    shopifyProductId,
    productId,
    variantCount: variants.length,
  });
}
