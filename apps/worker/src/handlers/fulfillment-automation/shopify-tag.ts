import type { SupabaseClient } from "@supabase/supabase-js";
import { log } from "@fabble/shared";

import { getShopifyClient } from "../shopify/backfill";

interface ConnectedShopifyIntegration {
  id: string;
}

interface TagsAddData {
  tagsAdd?: {
    userErrors?: { field?: string[]; message: string }[];
  };
}

/**
 * Adds a tag to a Shopify order via the additive `tagsAdd` mutation (rather
 * than a REST `PUT` of the full `tags` field, which would require reading
 * the order's current tags first and racing any concurrent edit in Shopify
 * admin). Best-effort: logs and returns rather than throwing, since a failed
 * tag write must never block the ERP-side "Not Interested" status this
 * workflow has already committed — the tag is a courtesy mirror for staff
 * who work from the Shopify admin, not the source of truth.
 */
export async function addShopifyOrderTag(supabase: SupabaseClient, shopifyOrderId: string, tag: string): Promise<void> {
  const { data: integration, error } = await supabase
    .from("integrations")
    .select("id")
    .eq("provider", "shopify")
    .eq("status", "connected")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<ConnectedShopifyIntegration>();
  if (error || !integration) {
    log("warn", "worker.fulfillment-automation", "shopify not connected, skipping tag write-back", { shopifyOrderId, tag });
    return;
  }

  try {
    const client = await getShopifyClient(supabase, integration.id);
    const gid = `gid://shopify/Order/${shopifyOrderId}`;
    const result = await client.graphql<TagsAddData>(
      `mutation FulfillmentAutomationTagsAdd($id: ID!, $tags: [String!]!) {
        tagsAdd(id: $id, tags: $tags) {
          userErrors { field message }
        }
      }`,
      { id: gid, tags: [tag] },
    );
    const userErrors = result.data?.tagsAdd?.userErrors ?? [];
    if (userErrors.length > 0) {
      log("error", "worker.fulfillment-automation", "shopify tagsAdd returned user errors", {
        shopifyOrderId,
        tag,
        errors: userErrors,
      });
    }
  } catch (err) {
    log("error", "worker.fulfillment-automation", "failed to write Shopify order tag", {
      shopifyOrderId,
      tag,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
