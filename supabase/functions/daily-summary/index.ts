// Daily WhatsApp business summary (spec 11, Phase 4).
// Pilot migration of apps/worker/src/handlers/automations/index.ts#sendDailySummary
// to a Supabase Edge Function, triggered by pg_cron via pg_net.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { bufferFromBytea, decryptCredentials, getEncryptionKeyFromEnv } from "../_shared/crypto.ts";
import { WhatsAppClient, type WhatsAppCredentials } from "../_shared/whatsapp.ts";

interface IntegrationRow {
  status: string;
  credentials_encrypted: string;
}

async function loadWhatsAppCredentials(
  supabase: ReturnType<typeof createClient>,
): Promise<WhatsAppCredentials | null> {
  const { data, error } = await supabase
    .from("integrations")
    .select("status, credentials_encrypted")
    .eq("provider", "whatsapp")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<IntegrationRow>();

  if (error || !data || data.status !== "connected") return null;

  const envelope = bufferFromBytea(data.credentials_encrypted);
  return decryptCredentials(envelope, getEncryptionKeyFromEnv()) as WhatsAppCredentials;
}

Deno.serve(async (req) => {
  if (req.headers.get("Authorization") !== `Bearer ${Deno.env.get("CRON_SECRET")}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const credentials = await loadWhatsAppCredentials(supabase);
  const recipient = credentials?.summary_recipient_phone?.trim();
  if (!credentials || !recipient) {
    return new Response(JSON.stringify({ skipped: "no_recipient_or_not_connected" }), { status: 200 });
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data: newOrders, error: newOrdersError } = await supabase
    .from("orders")
    .select("total")
    .gte("created_at", since)
    .returns<{ total: number | null }[]>();
  if (newOrdersError) throw new Error(newOrdersError.message);
  const newOrderCount = newOrders?.length ?? 0;
  const newOrderRevenue = (newOrders ?? []).reduce((sum, o) => sum + Number(o.total ?? 0), 0);

  const { count: deliveredCount, error: deliveredError } = await supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("status", "delivered")
    .gte("updated_at", since);
  if (deliveredError) throw new Error(deliveredError.message);

  const { count: pendingCount, error: pendingError } = await supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .in("status", ["new", "confirming"]);
  if (pendingError) throw new Error(pendingError.message);

  const { count: inTransitCount, error: inTransitError } = await supabase
    .from("shipments")
    .select("id", { count: "exact", head: true })
    .in("status", ["in_transit", "out_for_delivery"]);
  if (inTransitError) throw new Error(inTransitError.message);

  const { data: lowStockLevels, error: lowStockError } = await supabase
    .from("inventory_levels")
    .select("variant_id, available, reorder_point")
    .returns<{ variant_id: string; available: number; reorder_point: number }[]>();
  if (lowStockError) throw new Error(lowStockError.message);
  const lowStockVariants = new Set(
    (lowStockLevels ?? []).filter((l) => l.available <= l.reorder_point).map((l) => l.variant_id),
  );

  const message = [
    `📊 Fabble daily summary (last 24h)`,
    `New orders: ${newOrderCount} (Rs ${newOrderRevenue.toLocaleString("en-PK")})`,
    `Delivered: ${deliveredCount ?? 0}`,
    `Pending confirmation: ${pendingCount ?? 0}`,
    `In transit: ${inTransitCount ?? 0}`,
    `Low stock variants: ${lowStockVariants.size}`,
  ].join("\n");

  const client = new WhatsAppClient(credentials.token, credentials.phone_number_id);
  try {
    await client.sendText(recipient, message);
  } catch (err) {
    console.error(JSON.stringify({ at: "daily-summary", level: "error", error: String(err) }));
    return new Response(JSON.stringify({ error: "send_failed" }), { status: 500 });
  }

  return new Response(JSON.stringify({ ok: true, newOrderCount, newOrderRevenue }), { status: 200 });
});
