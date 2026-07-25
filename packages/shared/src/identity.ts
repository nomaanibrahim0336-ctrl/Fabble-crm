/**
 * Identity resolution (spec 4.3 — CRITICAL).
 *
 * Phone number is the MASTER identity key. When an identity arrives from any
 * channel (Shopify webhook, WhatsApp message, ManyChat flow, courier
 * consignee, manual form), normalize the phone to E.164 (+92...), look up the
 * existing customer, merge into it if found, else create one. WhatsApp
 * `wa_id`, ManyChat subscriber, Shopify customer and courier consignee must
 * all collapse into ONE customer record.
 *
 * The function is deliberately framework-agnostic: it accepts whatever
 * Supabase client the caller has, so it is reusable verbatim from
 * - apps/web API routes — pass the SERVICE-ROLE admin client
 *   (`createAdminClient()`); RLS allows customer writes only for agent+ and
 *   system ingestion (webhooks) has no user session at all.
 * - apps/worker — pass the worker's service-role client
 *   (`getServiceClient()`).
 *
 * The client is typed structurally (anything exposing `.from()`), so this
 * package does not depend on @supabase/supabase-js — both `createClient`
 * (supabase-js) and `createServerClient` (@supabase/ssr) instances match.
 *
 * Concurrency note: when a phone (the master key) is present, creation goes
 * through the `upsert_customer_by_phone` RPC, an atomic `INSERT ... ON
 * CONFLICT (phone) WHERE phone IS NOT NULL` that cannot hit the 23505 race
 * (load test findings F1/F2, docs/LoadTestReport.md). The legacy
 * lookup-then-insert + catch-23505-and-reread path is kept as a fallback and
 * for channel-id-only identities (which have no phone to upsert on).
 */

import { normalizePhone } from "./phone";

/**
 * Minimal structural type matched by every Supabase client flavour.
 * The PostgREST query-builder chain is typed `any` on purpose — the calls
 * below are narrow and covered by the concrete clients in apps/web/worker.
 */
export interface SupabaseLikeClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc(fn: string, args?: Record<string, unknown>): any;
}

/** Incoming identity from any channel. Everything optional except that at
 * least one identifier (phone or a channel id) must be present. */
export interface CustomerIdentity {
  phone?: string | null;
  /** WhatsApp ID — digits with country code (e.g. `923001234567`). */
  wa_id?: string | null;
  shopify_customer_id?: string | null;
  manychat_subscriber_id?: string | null;
  instagram_username?: string | null;
  facebook_psid?: string | null;
  email?: string | null;
  full_name?: string | null;
  city?: string | null;
  address?: string | null;
  /** 'shopify' | 'instagram_dm' | 'whatsapp' | 'facebook' | 'manual' */
  source?: string | null;
}

/** Channel-specific external-id columns, in lookup priority order. */
const CHANNEL_ID_COLUMNS = [
  "shopify_customer_id",
  "wa_id",
  "manychat_subscriber_id",
  "facebook_psid",
  "instagram_username",
] as const;

type ChannelIdColumn = (typeof CHANNEL_ID_COLUMNS)[number];

/** Columns merged with the "fill missing, never overwrite non-null" rule. */
const MERGE_COLUMNS = [
  "phone",
  "wa_id",
  "shopify_customer_id",
  "manychat_subscriber_id",
  "instagram_username",
  "facebook_psid",
  "email",
  "full_name",
  "city",
  "address",
  "source",
] as const;

type MergeColumn = (typeof MERGE_COLUMNS)[number];

type CustomerRow = { id: string } & Record<MergeColumn, string | null>;

const CUSTOMER_COLUMNS = `id, ${MERGE_COLUMNS.join(", ")}`;

/** Postgres unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = "23505";

/**
 * Maximum `mergeInto` phone-collision recursions. One is sufficient by
 * construction (the retry drops the phone, so it cannot collide again);
 * this is a guard against a future refactor silently making the recursion
 * unbounded, not a limit the current code is expected to approach.
 */
const MAX_MERGE_DEPTH = 1;

function clean(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Resolves an incoming identity to exactly one `customers` row and returns
 * its id. Lookup order: normalized phone first (master key), then each
 * channel-specific external id. On a hit, missing fields are filled in
 * (non-null values are never overwritten with anything); on a miss, a new
 * customer is inserted.
 *
 * Throws when the identity carries no usable identifier at all, or on
 * unexpected database errors.
 */
export async function upsertCustomerByIdentity(
  supabase: SupabaseLikeClient,
  identity: CustomerIdentity,
): Promise<string> {
  // Normalize the master key. A wa_id is a phone number in disguise
  // (country code + subscriber digits), so it can stand in when no explicit
  // phone was provided.
  const rawPhone = clean(identity.phone);
  const waId = clean(identity.wa_id);
  const phone =
    (rawPhone ? normalizePhone(rawPhone) : null) ??
    (waId ? normalizePhone(waId) : null);

  const incoming: Record<MergeColumn, string | null> = {
    phone,
    wa_id: waId,
    shopify_customer_id: clean(identity.shopify_customer_id),
    manychat_subscriber_id: clean(identity.manychat_subscriber_id),
    instagram_username: clean(identity.instagram_username),
    facebook_psid: clean(identity.facebook_psid),
    email: clean(identity.email),
    full_name: clean(identity.full_name),
    city: clean(identity.city),
    address: clean(identity.address),
    source: clean(identity.source),
  };

  const hasChannelId = CHANNEL_ID_COLUMNS.some((col) => incoming[col] !== null);
  if (!phone && !hasChannelId) {
    throw new Error(
      "upsertCustomerByIdentity: identity must include a phone or at least one channel id.",
    );
  }

  // --- 1. Lookup: phone (master key) first, then channel ids. -------------
  let existing = phone ? await findBy(supabase, "phone", phone) : null;
  if (!existing) {
    for (const column of CHANNEL_ID_COLUMNS) {
      const value = incoming[column];
      if (!value) continue;
      existing = await findBy(supabase, column, value);
      if (existing) break;
    }
  }

  // --- 2. Merge into the existing row (fill-missing only). ----------------
  if (existing) {
    return mergeInto(supabase, existing, incoming);
  }

  // --- 3a. No match, phone present: atomic get-or-create via RPC. ----------
  // `upsert_customer_by_phone` is an atomic ON CONFLICT upsert on the partial
  // phone unique index, so concurrent first-contacts from the same number
  // cannot race to a 23505 (load test F1/F2). Fill-missing merge then runs
  // against the row it returns.
  if (phone) {
    const { data: rpcId, error: rpcError } = await supabase.rpc(
      "upsert_customer_by_phone",
      { p_incoming: incoming },
    );
    if (!rpcError && rpcId) {
      const row = await findBy(supabase, "phone", phone);
      if (row) return mergeInto(supabase, row, incoming);
      return rpcId as string;
    }
    // Unexpected RPC failure: fall through to the legacy insert + recover path.
  }

  // --- 3b. No phone (channel-id-only) or RPC fallback: insert, recovering --
  // ---     from a concurrent insert on any unique index by re-reading. -----
  const { data, error } = await supabase
    .from("customers")
    .insert(incoming)
    .select("id")
    .single();

  if (!error && data) return (data as { id: string }).id;

  if (error && error.code === UNIQUE_VIOLATION) {
    if (phone) {
      const winner = await findBy(supabase, "phone", phone);
      if (winner) return mergeInto(supabase, winner, incoming);
    }
    for (const column of CHANNEL_ID_COLUMNS) {
      const value = incoming[column];
      if (!value) continue;
      const winner = await findBy(supabase, column, value);
      if (winner) return mergeInto(supabase, winner, incoming);
    }
  }

  throw new Error(
    `upsertCustomerByIdentity: insert failed: ${error?.message ?? "no row returned"}`,
  );
}

async function findBy(
  supabase: SupabaseLikeClient,
  column: "phone" | ChannelIdColumn,
  value: string,
): Promise<CustomerRow | null> {
  const { data, error } = await supabase
    .from("customers")
    .select(CUSTOMER_COLUMNS)
    .eq(column, value)
    .order("created_at", { ascending: true }) // deterministic: oldest row wins
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(
      `upsertCustomerByIdentity: lookup by ${column} failed: ${error.message}`,
    );
  }
  return (data as CustomerRow | null) ?? null;
}

/**
 * Fills the existing row's missing fields from `incoming`. Never overwrites
 * a non-null value, and never writes null over anything. If setting the
 * phone collides with another customer row (the phone already belongs to a
 * different record), the phone is left off this row — a true row-merge is a
 * later-step concern — and that other row wins as the return value.
 */
async function mergeInto(
  supabase: SupabaseLikeClient,
  existing: CustomerRow,
  incoming: Record<MergeColumn, string | null>,
  depth = 0,
): Promise<string> {
  // The phone-collision branch below recurses. That recursion is bounded at
  // one level by construction -- it re-calls with `phone: null`, so the
  // retry cannot raise the same unique violation again -- but nothing
  // asserted that invariant, leaving a future refactor free to reintroduce
  // unbounded recursion with no test to catch it. Fail loudly instead of
  // spinning.
  if (depth > MAX_MERGE_DEPTH) {
    throw new Error(
      `upsertCustomerByIdentity: merge recursion exceeded depth ${MAX_MERGE_DEPTH} for customer ${existing.id} -- phone-collision resolution is not converging.`,
    );
  }
  const patch: Partial<Record<MergeColumn, string>> = {};
  for (const column of MERGE_COLUMNS) {
    const value = incoming[column];
    if (value !== null && existing[column] === null) {
      patch[column] = value;
    }
  }

  if (Object.keys(patch).length === 0) return existing.id;

  const { error } = await supabase
    .from("customers")
    .update(patch)
    .eq("id", existing.id);

  if (error) {
    if (error.code === UNIQUE_VIOLATION && patch.phone) {
      // The phone belongs to another row already. Prefer the phone owner
      // (phone is the master key); retry the rest of the patch on it.
      const owner = await findBy(supabase, "phone", patch.phone);
      if (owner && owner.id !== existing.id) {
        const { phone: _phone, ...rest } = patch;
        if (Object.keys(rest).length > 0) {
          // Re-apply fill-missing against the owner row.
          return mergeInto(supabase, owner, { ...incoming, phone: null }, depth + 1);
        }
        return owner.id;
      }
    }
    throw new Error(
      `upsertCustomerByIdentity: update of ${existing.id} failed: ${error.message}`,
    );
  }
  return existing.id;
}
