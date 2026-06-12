import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptCredentials, getEncryptionKeyFromEnv, WhatsAppClient, type WhatsAppCredentials } from "@fabble/shared";

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

/**
 * Loads and decrypts the connected WhatsApp integration's credentials and
 * builds a {@link WhatsAppClient}. Returns `null` when WhatsApp isn't
 * connected — callers should log and skip rather than fail the job, since a
 * disconnected integration is not a transient error.
 */
export async function getConnectedWhatsAppClient(supabase: SupabaseClient): Promise<WhatsAppClient | null> {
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
  return new WhatsAppClient(credentials.token, credentials.phone_number_id, credentials.waba_id);
}

/**
 * Returns the WhatsApp number configured to receive the daily business
 * summary (`summary_recipient_phone`), or `null` if WhatsApp isn't
 * connected or no recipient is configured.
 */
export async function getWhatsAppSummaryRecipient(supabase: SupabaseClient): Promise<string | null> {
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
  return credentials.summary_recipient_phone?.trim() || null;
}

/** Structured, phone-free logging (spec 9.5). */
export function log(level: "info" | "warn" | "error", message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ at: "worker.whatsapp", level, message, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Maps a Graph API mime type to a file extension for the storage path. */
export function extensionFromMime(mimeType: string | null): string {
  if (!mimeType) return "";
  const base = mimeType.split(";")[0]?.trim().toLowerCase();
  const map: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/3gpp": ".3gp",
    "audio/aac": ".aac",
    "audio/mp4": ".m4a",
    "audio/mpeg": ".mp3",
    "audio/amr": ".amr",
    "audio/ogg": ".ogg",
    "application/pdf": ".pdf",
  };
  return map[base ?? ""] ?? "";
}
