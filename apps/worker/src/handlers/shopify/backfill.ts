import type { SupabaseClient } from "@supabase/supabase-js";
import { byteaToBuffer, decryptCredentials, getEncryptionKeyFromEnv, ShopifyAdminClient } from "@fabble/shared";

import { upsertCustomerFromShopify } from "./customers";
import { applyInventoryLevelFromShopify } from "./inventory";
import { upsertOrderFromShopify } from "./orders";
import { upsertProductFromShopify } from "./products";
import {
  errMsg,
  log,
  type ShopifyCustomerPayload,
  type ShopifyInventoryLevelPayload,
  type ShopifyOrderPayload,
  type ShopifyProductPayload,
} from "./util";

/** Page size for every paginated REST list call (Shopify max is 250). */
const PAGE_SIZE = "250";

/** How far back the initial orders backfill reaches (spec 5C). */
const BACKFILL_ORDER_DAYS = 90;

interface ShopifyCredentials {
  access_token: string;
  shop_domain: string;
}

interface IntegrationCredsRow {
  id: string;
  status: string;
  credentials_encrypted: string;
}

/**
 * Loads and decrypts the stored Shopify credentials for `integrationId` and
 * builds a {@link ShopifyAdminClient} from them. Throws (job fails/retries)
 * if the integration is missing, disconnected, or undecryptable.
 */
export async function getShopifyClient(
  supabase: SupabaseClient,
  integrationId: string,
): Promise<ShopifyAdminClient> {
  const { data, error } = await supabase
    .from("integrations")
    .select("id, status, credentials_encrypted")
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

  const envelope = byteaToBuffer(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as ShopifyCredentials;
  return new ShopifyAdminClient(credentials.shop_domain, credentials.access_token);
}

interface ShopifyOrdersResponse {
  orders?: ShopifyOrderPayload[];
}
interface ShopifyProductsResponse {
  products?: ShopifyProductPayload[];
}
interface ShopifyCustomersResponse {
  customers?: ShopifyCustomerPayload[];
}
interface ShopifyInventoryLevelsResponse {
  inventory_levels?: ShopifyInventoryLevelPayload[];
}
interface ShopifyLocationsResponse {
  locations?: Array<{ id: number | string; name?: string | null }>;
}

/**
 * Paginated import of products + variants (spec 5C). Reuses the same
 * `upsertProductFromShopify` handler as the `products/create|update`
 * webhooks, so a product touched by both stays consistent.
 */
export async function backfillProducts(
  client: ShopifyAdminClient,
  supabase: SupabaseClient,
): Promise<number> {
  let count = 0;
  for await (const page of client.paginate<ShopifyProductsResponse>("/products.json", {
    limit: PAGE_SIZE,
  })) {
    if (!page.ok) {
      throw new Error(`products.json failed (${page.status}): ${page.text.slice(0, 200)}`);
    }
    for (const product of page.data?.products ?? []) {
      await upsertProductFromShopify(product, supabase);
      count += 1;
    }
  }
  log("info", "backfill: products done", { count });
  return count;
}

/**
 * Paginated import of customers (spec 5C). Reuses
 * `upsertCustomerFromShopify` — identity merge by phone (spec 4.3).
 */
export async function backfillCustomers(
  client: ShopifyAdminClient,
  supabase: SupabaseClient,
): Promise<number> {
  let count = 0;
  for await (const page of client.paginate<ShopifyCustomersResponse>("/customers.json", {
    limit: PAGE_SIZE,
  })) {
    if (!page.ok) {
      throw new Error(`customers.json failed (${page.status}): ${page.text.slice(0, 200)}`);
    }
    for (const customer of page.data?.customers ?? []) {
      await upsertCustomerFromShopify(customer, supabase);
      count += 1;
    }
  }
  log("info", "backfill: customers done", { count });
  return count;
}

/**
 * Paginated import of orders (spec 5C). `createdAtMin` (ISO timestamp)
 * limits the scan — the initial backfill passes "now minus 90 days"; the
 * nightly reconcile passes "now minus 2 days" to catch missed webhooks
 * (spec 13.2).
 */
export async function backfillOrders(
  client: ShopifyAdminClient,
  supabase: SupabaseClient,
  createdAtMin: string,
): Promise<number> {
  let count = 0;
  for await (const page of client.paginate<ShopifyOrdersResponse>("/orders.json", {
    limit: PAGE_SIZE,
    status: "any",
    created_at_min: createdAtMin,
  })) {
    if (!page.ok) {
      throw new Error(`orders.json failed (${page.status}): ${page.text.slice(0, 200)}`);
    }
    for (const order of page.data?.orders ?? []) {
      await upsertOrderFromShopify(order, supabase);
      count += 1;
    }
  }
  log("info", "backfill: orders done", { count, createdAtMin });
  return count;
}

/**
 * Imports current inventory levels for every variant already mapped to a
 * `shopify_inventory_item_id` (i.e. after {@link backfillProducts} has run),
 * across every Shopify location. Reuses `applyInventoryLevelFromShopify` so
 * locations get the same upsert/skip behaviour as the webhook path.
 */
export async function backfillInventoryLevels(
  client: ShopifyAdminClient,
  supabase: SupabaseClient,
): Promise<number> {
  const locationsRes = await client.rest<ShopifyLocationsResponse>("GET", "/locations.json");
  if (!locationsRes.ok) {
    throw new Error(`locations.json failed (${locationsRes.status}): ${locationsRes.text.slice(0, 200)}`);
  }
  const locations = locationsRes.data?.locations ?? [];

  // Map each Shopify location to a `locations` row before resolving
  // inventory levels — `applyInventoryLevelFromShopify` looks up locations
  // by `shopify_location_id`.
  for (const location of locations) {
    const { error } = await supabase.from("locations").upsert(
      {
        shopify_location_id: String(location.id),
        name: location.name ?? `Location ${location.id}`,
      },
      { onConflict: "shopify_location_id" },
    );
    if (error) {
      throw new Error(`upsert location failed: ${error.message}`);
    }
  }

  let count = 0;
  for (const location of locations) {
    for await (const page of client.paginate<ShopifyInventoryLevelsResponse>(
      "/inventory_levels.json",
      { limit: PAGE_SIZE, location_ids: String(location.id) },
    )) {
      if (!page.ok) {
        throw new Error(
          `inventory_levels.json failed (${page.status}): ${page.text.slice(0, 200)}`,
        );
      }
      for (const level of page.data?.inventory_levels ?? []) {
        await applyInventoryLevelFromShopify(level, supabase);
        count += 1;
      }
    }
  }
  log("info", "backfill: inventory levels done", { count, locationCount: locations.length });
  return count;
}

/**
 * One-time import after a Shopify store is connected (spec 5C): products +
 * variants, customers, the last 90 days of orders, then current inventory
 * levels (which depend on the products step having run first).
 */
export async function runShopifyBackfill(
  client: ShopifyAdminClient,
  supabase: SupabaseClient,
): Promise<void> {
  await backfillProducts(client, supabase);
  await backfillCustomers(client, supabase);

  const createdAtMin = new Date(
    Date.now() - BACKFILL_ORDER_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  await backfillOrders(client, supabase, createdAtMin);
  await backfillInventoryLevels(client, supabase);
}

/**
 * Nightly reconcile (spec 13.2): re-syncs orders updated in the last 2 days
 * and current inventory levels — the backstop for any webhook that was
 * missed or failed permanently.
 */
const RECONCILE_ORDER_LOOKBACK_DAYS = 2;

export async function runShopifyReconcile(
  client: ShopifyAdminClient,
  supabase: SupabaseClient,
): Promise<void> {
  const updatedAtMin = new Date(
    Date.now() - RECONCILE_ORDER_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  let count = 0;
  for await (const page of client.paginate<ShopifyOrdersResponse>("/orders.json", {
    limit: PAGE_SIZE,
    status: "any",
    updated_at_min: updatedAtMin,
  })) {
    if (!page.ok) {
      throw new Error(`orders.json failed (${page.status}): ${page.text.slice(0, 200)}`);
    }
    for (const order of page.data?.orders ?? []) {
      await upsertOrderFromShopify(order, supabase);
      count += 1;
    }
  }
  log("info", "reconcile: orders done", { count, updatedAtMin });

  await backfillInventoryLevels(client, supabase);
}

/**
 * Thin wrapper so the worker's sync-job processor can log+rethrow uniformly.
 * Mirrors the Meta Ads insights-sync handler's error surfacing
 * (handlers/meta/sync.ts): previously this only logged and rethrew, never
 * updating `integrations.last_error`/`last_sync_at` -- so a Shopify
 * backfill/reconcile that had been silently dying in BullMQ's failed set
 * for days could still show as healthy in Settings -> System Health.
 */
export async function runShopifySync(
  supabase: SupabaseClient,
  integrationId: string,
  mode: "backfill" | "reconcile",
): Promise<void> {
  const client = await getShopifyClient(supabase, integrationId);
  try {
    if (mode === "backfill") {
      await runShopifyBackfill(client, supabase);
    } else {
      await runShopifyReconcile(client, supabase);
    }
  } catch (error) {
    log("error", `shopify ${mode} failed`, { integrationId, error: errMsg(error) });
    await supabase
      .from("integrations")
      .update({ last_error: errMsg(error).slice(0, 1000) })
      .eq("id", integrationId);
    throw error;
  }

  await supabase
    .from("integrations")
    .update({ last_sync_at: new Date().toISOString(), last_error: null })
    .eq("id", integrationId);
}
