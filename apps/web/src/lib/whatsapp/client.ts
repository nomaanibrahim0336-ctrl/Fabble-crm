import { decryptCredentials, getEncryptionKeyFromEnv, WhatsAppClient, type WhatsAppCredentials } from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

export { WhatsAppClient, type WhatsAppCredentials, type WhatsAppTemplateComponent } from "@fabble/shared";

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

/**
 * Loads and decrypts the connected WhatsApp integration's credentials and
 * builds a {@link WhatsAppClient}. Pass the service-role client —
 * `credentials_encrypted` is never exposed through the anon-key RLS surface.
 * Returns `null` when WhatsApp isn't connected.
 */
export async function getConnectedWhatsAppClient(supabase: SupabaseClient): Promise<WhatsAppClient | null> {
  const credentials = await getConnectedWhatsAppCredentials(supabase);
  if (!credentials) return null;
  return new WhatsAppClient(credentials.token, credentials.phone_number_id, credentials.waba_id);
}

/** Loads and decrypts the connected WhatsApp integration's credentials, or `null` if not connected. */
export async function getConnectedWhatsAppCredentials(supabase: SupabaseClient): Promise<WhatsAppCredentials | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "whatsapp")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as WhatsAppCredentials;
  if (!credentials.token || !credentials.phone_number_id) {
    return null;
  }
  return credentials;
}
