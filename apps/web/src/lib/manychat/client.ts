import { timingSafeEqual } from "node:crypto";

import { decryptCredentials, getEncryptionKeyFromEnv, ManyChatClient } from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

export { ManyChatClient } from "@fabble/shared";

interface ManyChatCredentials {
  api_key: string;
  webhook_secret?: string;
}

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

/** Loads and decrypts the connected ManyChat integration's credentials, or `null` if not connected. */
export async function getConnectedManyChatCredentials(supabase: SupabaseClient): Promise<ManyChatCredentials | null> {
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
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as ManyChatCredentials;
  if (!credentials.api_key) return null;
  return credentials;
}

/** Builds a {@link ManyChatClient} for the connected integration, or `null` if not connected. */
export async function getConnectedManyChatClient(supabase: SupabaseClient): Promise<ManyChatClient | null> {
  const credentials = await getConnectedManyChatCredentials(supabase);
  if (!credentials) return null;
  return new ManyChatClient(credentials.api_key);
}

/**
 * Timing-safe comparison of the `X-Hub-Secret` header against the connected
 * ManyChat integration's configured webhook secret (spec 5.4). Returns
 * `false` (never throws) when ManyChat isn't connected or no secret is set —
 * inbound endpoints must treat that as "reject".
 */
export function verifyManyChatSecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
