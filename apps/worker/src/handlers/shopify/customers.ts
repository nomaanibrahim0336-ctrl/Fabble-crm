import type { SupabaseClient } from "@supabase/supabase-js";
import { upsertCustomerByIdentity } from "@fabble/shared";

import {
  errMsg,
  fullName,
  log,
  maskPhone,
  pickCustomerPhone,
  toIdString,
  type ShopifyCustomerPayload,
} from "./util";

/** Handler for `customers/create` and `customers/update`. */
export async function upsertCustomerFromShopify(
  customer: ShopifyCustomerPayload,
  supabase: SupabaseClient,
): Promise<void> {
  const phone = pickCustomerPhone(customer);
  const shopifyCustomerId = toIdString(customer.id);

  try {
    await upsertCustomerByIdentity(supabase, {
      phone,
      shopify_customer_id: shopifyCustomerId,
      email: customer.email ?? null,
      full_name: fullName(customer.first_name, customer.last_name),
      city: customer.default_address?.city ?? null,
      address: joinDefaultAddress(customer),
      source: "shopify",
    });
  } catch (error) {
    // A customer with neither phone nor resolvable identity is rare but not
    // fatal — log and move on rather than failing the whole job.
    log("warn", "could not resolve customer identity for customers webhook", {
      shopifyCustomerId,
      phone: maskPhone(phone),
      error: errMsg(error),
    });
    return;
  }

  log("info", "customer synced", {
    shopifyCustomerId,
    phone: maskPhone(phone),
  });
}

function joinDefaultAddress(customer: ShopifyCustomerPayload): string | null {
  const address = customer.default_address;
  if (!address) return null;
  const parts = [address.address1, address.address2].filter(
    (p): p is string => !!p && p.trim() !== "",
  );
  return parts.length > 0 ? parts.join(", ") : null;
}
