/**
 * Re-export shim — the Shopify Admin API client now lives in
 * `packages/shared/src/shopify.ts` so the worker (backfill/reconcile jobs,
 * spec 5C) can share it with the web app (OAuth/webhook registration).
 */
export { ShopifyAdminClient, SHOPIFY_API_VERSION, type ShopifyRestResponse } from "@fabble/shared";
