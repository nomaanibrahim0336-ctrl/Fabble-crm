-- =============================================================================
-- Migration 33: orders.source_dedupe_key — idempotency guard for inbound
-- order-creation webhooks that carry no provider-issued delivery id (spec 5.4).
--
-- ManyChat's "External Request" action retries on any non-2xx response or
-- timeout with no request id to dedupe on (unlike Shopify's
-- X-Shopify-Webhook-Id, guarded via webhook_events UNIQUE (provider,
-- external_id)). A retried DM-order flow must not create a second order for
-- the same checkout. The dedupe key is computed by the route from the
-- customer + item content, bucketed into a short time window, so retries of
-- the same checkout collapse onto one order while a genuinely new order from
-- the same customer later is not blocked.
-- =============================================================================

alter table public.orders
  add column source_dedupe_key text unique;

comment on column public.orders.source_dedupe_key is
  'Idempotency key for inbound order webhooks with no provider delivery id (e.g. ManyChat DM orders). NULL for Shopify/manual orders, which dedupe via shopify_order_id / staff action instead.';
