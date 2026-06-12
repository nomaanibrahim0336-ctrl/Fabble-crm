import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptCredentials, getEncryptionKeyFromEnv, ManyChatClient } from "@fabble/shared";

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

/** Loads and decrypts the connected ManyChat integration's credentials and builds a {@link ManyChatClient}. */
export async function getConnectedManyChatClient(supabase: SupabaseClient): Promise<ManyChatClient | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "manychat")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string; credentials_encrypted: string }>();

  if (error || !data || data.status !== "connected") {
    return null;
  }

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as { api_key?: string };
  if (!credentials.api_key) return null;
  return new ManyChatClient(credentials.api_key);
}

/**
 * Finds the conversation for `(channel, externalThreadId)`, creating it if
 * needed — automation actions that message a customer (`send_wa_template`,
 * `notify_team`, `create_task`) write to the same thread the inbox shows.
 */
export async function ensureConversation(
  supabase: SupabaseClient,
  channel: string,
  customerId: string | null,
  externalThreadId: string,
): Promise<string> {
  const { data: existing, error: selectError } = await supabase
    .from("conversations")
    .select("id")
    .eq("channel", channel)
    .eq("external_thread_id", externalThreadId)
    .maybeSingle<{ id: string }>();
  if (selectError) throw new Error(selectError.message);
  if (existing) return existing.id;

  const { data, error } = await supabase
    .from("conversations")
    .insert({
      customer_id: customerId,
      channel,
      external_thread_id: externalThreadId,
      status: "open",
      unread_count: 0,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) throw new Error(error?.message ?? "Failed to create conversation.");
  return data.id;
}
