import { byteaToBuffer, decryptCredentials, getEncryptionKeyFromEnv } from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

import { ShopifyAdminClient } from "./client";

interface ShopifyCredentials {
  shop_domain: string;
  access_token: string;
}

/**
 * Loads and decrypts the connected Shopify integration's credentials and
 * builds a {@link ShopifyAdminClient} from them (spec 6.4 two-way sync).
 * Pass the service-role client — `credentials_encrypted` is never exposed
 * through the anon-key RLS surface. Returns `null` when Shopify isn't
 * connected, so callers can treat the push as best-effort.
 */
export async function getConnectedShopifyAdminClient(
  supabase: SupabaseClient,
): Promise<ShopifyAdminClient | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "shopify")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = byteaToBuffer(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as ShopifyCredentials;
  if (!credentials.shop_domain || !credentials.access_token) {
    return null;
  }
  return new ShopifyAdminClient(credentials.shop_domain, credentials.access_token);
}
