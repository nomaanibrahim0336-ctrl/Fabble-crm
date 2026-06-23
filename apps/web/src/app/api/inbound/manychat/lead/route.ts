import { NextResponse } from "next/server";
import { z } from "zod";
import { upsertCustomerByIdentity } from "@fabble/shared";

import { apiError } from "@/lib/api-auth";
import { getConnectedManyChatCredentials, verifyManyChatSecret } from "@/lib/manychat/client";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const RATE_LIMIT = { limit: 60, windowSeconds: 10 };

const leadSchema = z.strictObject({
  phone: z.string().trim().min(1, "'phone' is required."),
  full_name: z.string().trim().min(1).nullish(),
  manychat_subscriber_id: z.union([z.string(), z.number()]).nullish(),
  product_interest: z.string().trim().min(1).nullish(),
});

/**
 * POST /api/inbound/manychat/lead — ManyChat External Request action (spec
 * 5.4): a flow captures name/phone/product interest, the Hub upserts the
 * customer (phone is the master identity key) and opens/refreshes a
 * `manychat`-channel conversation so agents can see the lead in the inbox.
 *
 * Secured with the per-integration `X-Hub-Secret` header — never session
 * auth, since ManyChat has no user session.
 */
export async function POST(request: Request) {
  const rateLimit = await checkRateLimit("inbound:manychat-lead", getClientIp(request), RATE_LIMIT.limit, RATE_LIMIT.windowSeconds);
  if (!rateLimit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests.");
  }

  const supabase = createAdminClient();

  const credentials = await getConnectedManyChatCredentials(supabase);
  if (!credentials || !verifyManyChatSecret(request.headers.get("x-hub-secret"), credentials.webhook_secret)) {
    return apiError(401, "UNAUTHORIZED", "Missing or invalid X-Hub-Secret header.");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = leadSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  }

  const subscriberId = parsed.data.manychat_subscriber_id != null ? String(parsed.data.manychat_subscriber_id) : null;

  let customerId: string;
  try {
    customerId = await upsertCustomerByIdentity(supabase, {
      phone: parsed.data.phone,
      full_name: parsed.data.full_name ?? null,
      manychat_subscriber_id: subscriberId,
      source: "manychat",
    });
  } catch (error) {
    return apiError(400, "INVALID_PHONE", error instanceof Error ? error.message : "Could not resolve the customer.");
  }

  const externalThreadId = subscriberId ?? parsed.data.phone;
  const preview = parsed.data.product_interest
    ? `Interested in: ${parsed.data.product_interest}`
    : "New lead from ManyChat";
  const now = new Date().toISOString();

  const { data: existing, error: selectError } = await supabase
    .from("conversations")
    .select("id, unread_count")
    .eq("channel", "manychat")
    .eq("external_thread_id", externalThreadId)
    .maybeSingle<{ id: string; unread_count: number }>();
  if (selectError) return apiError(500, "DB_ERROR", selectError.message);

  let conversationId: string;
  if (existing) {
    conversationId = existing.id;
    const { error } = await supabase
      .from("conversations")
      .update({
        customer_id: customerId,
        last_message_at: now,
        last_inbound_at: now,
        last_message_preview: preview,
        unread_count: existing.unread_count + 1,
        status: "open",
      })
      .eq("id", conversationId);
    if (error) return apiError(500, "DB_ERROR", error.message);
  } else {
    const { data, error } = await supabase
      .from("conversations")
      .insert({
        customer_id: customerId,
        channel: "manychat",
        external_thread_id: externalThreadId,
        status: "open",
        last_message_at: now,
        last_inbound_at: now,
        last_message_preview: preview,
        unread_count: 1,
      })
      .select("id")
      .single<{ id: string }>();
    if (error || !data) return apiError(500, "DB_ERROR", error?.message ?? "Failed to create conversation.");
    conversationId = data.id;
  }

  const { error: messageError } = await supabase.from("messages").insert({
    conversation_id: conversationId,
    direction: "inbound",
    sender: "customer",
    type: "text",
    body: preview,
    status: null,
    sent_at: now,
  });
  if (messageError) return apiError(500, "DB_ERROR", messageError.message);

  return NextResponse.json({ ok: true, customer_id: customerId, conversation_id: conversationId });
}
