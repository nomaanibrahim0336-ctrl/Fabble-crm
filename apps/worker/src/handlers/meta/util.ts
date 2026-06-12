import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptCredentials, encryptCredentials, getEncryptionKeyFromEnv } from "@fabble/shared";

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
export function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

/** Encodes an encryption envelope for a PostgREST `bytea` column (hex format: `\x...`). */
export function toByteaLiteral(buffer: Buffer): string {
  return `\\x${buffer.toString("hex")}`;
}

export interface MetaAdsCredentials {
  access_token: string;
}

interface IntegrationCredsRow {
  id: string;
  status: string;
  credentials_encrypted: string;
  token_expires_at: string | null;
}

/**
 * Loads and decrypts the stored Meta Ads access token for `integrationId`.
 * Throws (job fails/retries) if the integration is missing, disconnected, or
 * undecryptable.
 */
export async function getConnectedMetaAdsCredentials(
  supabase: SupabaseClient,
  integrationId: string,
): Promise<{ accessToken: string; tokenExpiresAt: string | null }> {
  const { data, error } = await supabase
    .from("integrations")
    .select("id, status, credentials_encrypted, token_expires_at")
    .eq("id", integrationId)
    .maybeSingle<IntegrationCredsRow>();
  if (error) {
    throw new Error(`load integration failed: ${error.message}`);
  }
  if (!data) {
    throw new Error(`integration ${integrationId} not found`);
  }
  if (data.status !== "connected") {
    throw new Error(`integration ${integrationId} is not connected (status: ${data.status})`);
  }

  const envelope = bufferFromBytea(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as MetaAdsCredentials;
  return { accessToken: credentials.access_token, tokenExpiresAt: data.token_expires_at };
}

/** Encrypts a fresh Meta Ads access token and stores it on the `integrations` row. */
export async function saveMetaAdsToken(
  supabase: SupabaseClient,
  integrationId: string,
  accessToken: string,
  tokenExpiresAt: string | null,
): Promise<void> {
  const envelope = encryptCredentials({ access_token: accessToken }, getEncryptionKeyFromEnv());
  const { error } = await supabase
    .from("integrations")
    .update({
      credentials_encrypted: toByteaLiteral(envelope),
      token_expires_at: tokenExpiresAt,
      last_error: null,
    })
    .eq("id", integrationId);
  if (error) {
    throw new Error(`save meta_ads token failed: ${error.message}`);
  }
}

export function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function log(level: "info" | "warn" | "error", message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ at: "worker.meta_ads", level, message, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
