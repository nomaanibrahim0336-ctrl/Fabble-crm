import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptCredentials, getEncryptionKeyFromEnv, MetaAdsClient } from "@fabble/shared";

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

interface MetaAdsCredentials {
  access_token: string;
}

/**
 * Builds a {@link MetaAdsClient} from the connected `meta_ads` integration's
 * stored access token, or null if Meta Ads is not connected (spec 5.2).
 */
export async function getConnectedMetaAdsClient(supabase: SupabaseClient): Promise<MetaAdsClient | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "meta_ads")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as MetaAdsCredentials;
  if (!credentials.access_token) return null;

  return new MetaAdsClient(credentials.access_token);
}
