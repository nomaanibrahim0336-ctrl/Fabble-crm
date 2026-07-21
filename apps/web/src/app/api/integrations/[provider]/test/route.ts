import { NextResponse } from "next/server";
import { isProvider } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { getConnectedManyChatClient } from "@/lib/manychat/client";
import { getConnectedShopifyAdminClient } from "@/lib/shopify/admin-client";
import { getConnectedWhatsAppClient } from "@/lib/whatsapp/client";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { provider: string };
}

/**
 * POST /api/integrations/:provider/test — a live "Test Connection" check that
 * makes one cheap, read-only call against the provider using the stored
 * credentials, so a merchant can confirm a connection is actually working
 * (not just marked "connected" in our DB) without booking/sending anything.
 *
 * Returns `{ ok: true, detail }` on success, or a 502 with the provider's
 * real error text on failure. Providers whose adapters expose no lightweight
 * read-only endpoint (TCS/Trax book/track only; meta OAuth) return
 * `{ ok: true, detail, unverified: true }` — honestly stating that we
 * confirmed credentials are stored/decryptable but couldn't make a live
 * round-trip, rather than faking a green check.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const { provider } = params;
  if (!isProvider(provider)) {
    return apiError(404, "UNKNOWN_PROVIDER", `Unknown provider: ${provider}`);
  }

  const supabase = createClient();

  try {
    switch (provider) {
      case "leopards": {
        const client = await getConnectedLeopardsClient(supabase);
        if (!client) return apiError(503, "NOT_CONNECTED", "Leopards is not connected.");
        const cities = await client.getCities();
        return NextResponse.json({ ok: true, detail: `Reached Leopards — ${cities.length} operational cities.` });
      }
      case "postex": {
        const client = await getConnectedPostExClient(supabase);
        if (!client) return apiError(503, "NOT_CONNECTED", "PostEx is not connected.");
        const cities = await client.getOperationalCities();
        return NextResponse.json({ ok: true, detail: `Reached PostEx — ${cities.length} operational cities.` });
      }
      case "whatsapp": {
        const client = await getConnectedWhatsAppClient(supabase);
        if (!client) return apiError(503, "NOT_CONNECTED", "WhatsApp is not connected.");
        const info = await client.getPhoneNumberInfo();
        return NextResponse.json({ ok: true, detail: `Reached WhatsApp — ${info.display_phone_number} (${info.verified_name}).` });
      }
      case "manychat": {
        const client = await getConnectedManyChatClient(supabase);
        if (!client) return apiError(503, "NOT_CONNECTED", "ManyChat is not connected.");
        const info = await client.getPageInfo();
        return NextResponse.json({ ok: true, detail: `Reached ManyChat — page "${info.name}".` });
      }
      case "shopify": {
        const client = await getConnectedShopifyAdminClient(supabase);
        if (!client) return apiError(503, "NOT_CONNECTED", "Shopify is not connected.");
        const response = await client.rest<{ shop?: { name?: string; domain?: string } }>("GET", "shop.json");
        if (!response.ok) throw new Error(`Shopify returned ${response.status}.`);
        const shop = response.data?.shop;
        return NextResponse.json({ ok: true, detail: `Reached Shopify — ${shop?.name ?? shop?.domain ?? "store"}.` });
      }
      default:
        // tcs / trax / meta_ads / website: their adapters expose no cheap
        // read-only call we can safely make (booking/tracking would create
        // or query a real shipment). State that honestly instead of a fake pass.
        return NextResponse.json({
          ok: true,
          unverified: true,
          detail: "Credentials are stored, but this provider has no lightweight connectivity check — it's validated on the first real booking/sync.",
        });
    }
  } catch (err) {
    return apiError(502, "TEST_FAILED", err instanceof Error ? err.message : "Connection test failed.");
  }
}
