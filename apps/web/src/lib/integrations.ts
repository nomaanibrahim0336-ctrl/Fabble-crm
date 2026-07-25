import {
  log,
  PROVIDERS,
  PROVIDER_CONFIG,
  type CredentialField,
  type IntegrationAuthType,
  type IntegrationStatus,
  type Provider,
} from "@fabble/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Server-side helpers for the integrations credential vault (spec 4.2, 5, 8).
 * Shared by GET /api/integrations, the per-provider action routes and the
 * Settings → Integrations server component.
 *
 * SECURITY: `credentials_encrypted` is deliberately absent from every select
 * and every type in this module — ciphertext (let alone plaintext) never
 * leaves the server runtime (spec section 9.1).
 */

// Loosened generics: both `createServerClient` (@supabase/ssr) and
// `createClient` (supabase-js) instances are accepted.
type AnySupabaseClient = SupabaseClient<any, any, any>;

/** Columns safe to read for list/status purposes. NEVER add credentials_encrypted. */
export const INTEGRATION_SAFE_COLUMNS =
  "id, provider, display_name, status, auth_type, external_account_id, " +
  "token_expires_at, last_sync_at, last_error, connected_by, updated_at";

export interface IntegrationRow {
  id: string;
  provider: Provider;
  display_name: string | null;
  status: IntegrationStatus;
  auth_type: IntegrationAuthType | null;
  external_account_id: string | null;
  token_expires_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  connected_by: string | null;
  updated_at: string;
}

/**
 * One entry per provider for the Integrations page / GET /api/integrations.
 * Providers without a DB row are synthesized as `disconnected`.
 */
export interface IntegrationSummary {
  provider: Provider;
  display_name: string;
  description: string;
  status: IntegrationStatus;
  auth_type: IntegrationAuthType;
  /** Connect-form field config (labels/keys only — never values). */
  fields: CredentialField[];
  external_account_id: string | null;
  token_expires_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
}

/**
 * Returns one {@link IntegrationSummary} for each of the nine providers,
 * merging DB rows (where they exist) with the static provider registry.
 */
export async function listIntegrations(
  supabase: AnySupabaseClient,
): Promise<IntegrationSummary[]> {
  const { data, error } = await supabase
    .from("integrations")
    .select(INTEGRATION_SAFE_COLUMNS)
    .order("updated_at", { ascending: false })
    .returns<IntegrationRow[]>();

  if (error) {
    throw new Error(`Failed to load integrations: ${error.message}`);
  }

  // Newest row wins should duplicates ever exist (no UNIQUE on provider).
  const byProvider = new Map<Provider, IntegrationRow>();
  for (const row of data ?? []) {
    if (!byProvider.has(row.provider)) byProvider.set(row.provider, row);
  }

  return PROVIDERS.map((provider) => {
    const config = PROVIDER_CONFIG[provider];
    const row = byProvider.get(provider);
    return {
      provider,
      display_name: row?.display_name ?? config.displayName,
      description: config.description,
      status: row?.status ?? "disconnected",
      auth_type: config.authType,
      fields: config.fields,
      external_account_id: row?.external_account_id ?? null,
      token_expires_at: row?.token_expires_at ?? null,
      last_sync_at: row?.last_sync_at ?? null,
      last_error: row?.last_error ?? null,
    };
  });
}

/** Latest `integrations` row for a provider (safe columns only), or null. */
export async function findIntegrationRow(
  supabase: AnySupabaseClient,
  provider: Provider,
): Promise<IntegrationRow | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select(INTEGRATION_SAFE_COLUMNS)
    .eq("provider", provider)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<IntegrationRow>();

  if (error) {
    throw new Error(`Failed to load integration '${provider}': ${error.message}`);
  }
  return data ?? null;
}

/**
 * Encodes an encryption envelope for a PostgREST `bytea` column
 * (hex format: `\x...`).
 */
export function toByteaLiteral(buffer: Buffer): string {
  return `\\x${buffer.toString("hex")}`;
}

export interface AuditEntry {
  user_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/**
 * Appends to the audit trail (spec 9.6). Best-effort: a failed audit insert
 * is logged but does not roll back the action itself. Snapshots must NEVER
 * contain credentials — pass status/metadata fields only.
 */
export async function insertAuditLog(
  supabase: AnySupabaseClient,
  entry: AuditEntry,
): Promise<void> {
  const { error } = await supabase.from("audit_log").insert({
    user_id: entry.user_id,
    action: entry.action,
    entity_type: entry.entity_type,
    entity_id: entry.entity_id,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
  if (error) {
    log("error", "api.audit-log", "audit_log insert failed", { action: entry.action, error: error.message });
  }
}
