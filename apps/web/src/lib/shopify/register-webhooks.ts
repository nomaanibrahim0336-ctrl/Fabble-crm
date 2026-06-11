import type { ShopifyAdminClient } from "./client";

/**
 * Webhook registration (spec 5.1 step 4: "register webhooks immediately"
 * after the token exchange).
 *
 * All topics point at `{APP_URL}/api/webhooks/shopify` — the receiver route
 * itself ships in step 5B; registering first is fine (Shopify only validates
 * the address format, deliveries before 5B would simply fail and be retried
 * by Shopify up to its 19-attempt limit, with the nightly reconcile job as
 * the ultimate backstop, spec 13.2).
 */

/** Topics from the spec 5.1 webhook table. */
export const SHOPIFY_WEBHOOK_TOPICS = [
  "orders/create",
  "orders/updated",
  "orders/cancelled",
  "checkouts/create",
  "checkouts/update",
  "products/create",
  "products/update",
  "inventory_levels/update",
  "customers/create",
  "customers/update",
  "fulfillments/update",
  "app/uninstalled",
] as const;

export type ShopifyWebhookTopic = (typeof SHOPIFY_WEBHOOK_TOPICS)[number];

export interface WebhookRegistrationResult {
  registered: string[];
  failed: Array<{ topic: string; error: string }>;
}

interface RestWebhookErrorBody {
  errors?: unknown;
}

/**
 * Registers all spec 5.1 topics via REST
 * (`POST /admin/api/2024-10/webhooks.json`). Per-topic failures are
 * collected, never thrown — the OAuth callback must not crash because a
 * (possibly fake dev) store rejected a registration; failures are surfaced
 * through `integrations.last_error`.
 *
 * Idempotent on reconnect: Shopify answers 422 "address ... has already been
 * taken" for an existing (topic, address) pair — treated as success.
 */
export async function registerShopifyWebhooks(
  client: ShopifyAdminClient,
  appUrl: string,
): Promise<WebhookRegistrationResult> {
  const address = `${appUrl.replace(/\/+$/, "")}/api/webhooks/shopify`;
  const result: WebhookRegistrationResult = { registered: [], failed: [] };

  for (const topic of SHOPIFY_WEBHOOK_TOPICS) {
    try {
      const response = await client.rest<RestWebhookErrorBody>(
        "POST",
        "/webhooks.json",
        { webhook: { topic, address, format: "json" } },
      );

      if (response.ok) {
        result.registered.push(topic);
        continue;
      }

      const detail = JSON.stringify(response.data?.errors ?? response.text).slice(
        0,
        300,
      );
      // 422 "for this topic has already been taken" = already registered.
      if (response.status === 422 && /already been taken/i.test(detail)) {
        result.registered.push(topic);
        continue;
      }
      result.failed.push({
        topic,
        error: `HTTP ${response.status}: ${detail}`,
      });
    } catch (error) {
      result.failed.push({
        topic,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return result;
}
