import { NextResponse } from "next/server";
import { z } from "zod";
import { isWithinWhatsAppWindow, type WhatsAppTemplateComponent } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedWhatsAppClient } from "@/lib/whatsapp/client";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

interface ConversationRow {
  id: string;
  channel: string;
  external_thread_id: string;
  last_inbound_at: string | null;
}

/** GET /api/conversations/:id/messages — thread history, oldest first (spec 6.5 / 8). */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();

  const { data: conversation, error: conversationError } = await supabase
    .from("conversations")
    .select(
      "id, channel, external_thread_id, status, assigned_to, last_inbound_at, unread_count, customer_id, customers(id, full_name, phone)",
    )
    .eq("id", params.id)
    .maybeSingle();
  if (conversationError) {
    return apiError(500, "DB_ERROR", conversationError.message);
  }
  if (!conversation) {
    return apiError(404, "NOT_FOUND", "Conversation not found.");
  }

  const { data: messages, error } = await supabase
    .from("messages")
    .select("id, direction, sender, type, body, media_url, status, sent_at, created_at")
    .eq("conversation_id", params.id)
    .order("sent_at", { ascending: true, nullsFirst: false });
  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  const signedMessages = await Promise.all(
    (messages ?? []).map(async (message) => {
      if (!message.media_url) return message;
      const { data: signed } = await supabase.storage
        .from("whatsapp-media")
        .createSignedUrl(message.media_url, 3600);
      return { ...message, media_url: signed?.signedUrl ?? null };
    }),
  );

  let recentOrders: unknown[] = [];
  if (conversation.customer_id) {
    const { data: orders } = await supabase
      .from("orders")
      .select("id, order_number, status, channel, total, created_at")
      .eq("customer_id", conversation.customer_id)
      .order("created_at", { ascending: false })
      .limit(3);
    recentOrders = orders ?? [];
  }

  // Opening a thread marks it read (spec 6.5).
  if (conversation.unread_count > 0) {
    await supabase.from("conversations").update({ unread_count: 0 }).eq("id", params.id);
    conversation.unread_count = 0;
  }

  return NextResponse.json({
    conversation,
    messages: signedMessages,
    recent_orders: recentOrders,
    within_whatsapp_window: isWithinWhatsAppWindow(conversation.last_inbound_at),
  });
}

const sendSchema = z.union([
  z.strictObject({ body: z.string().trim().min(1, "Message body is required.") }),
  z.strictObject({ note: z.string().trim().min(1, "Note body is required.") }),
  z.strictObject({
    template: z.strictObject({
      name: z.string().trim().min(1, "Template name is required."),
      language: z.string().trim().min(1, "Template language is required."),
      components: z
        .array(
          z.strictObject({
            type: z.string(),
            parameters: z.array(z.strictObject({ type: z.string(), text: z.string() })),
          }),
        )
        .optional(),
    }),
  }),
]);

/**
 * POST /api/conversations/:id/messages — send an outbound message (spec 5.3 / 6.5 / 8).
 *
 * Body is `{ body: string }` for a free-form text reply (only inside the 24h
 * customer-service window) or `{ template: { name, language, components? } }`
 * for an approved template (sendable any time). WhatsApp-only for now.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("inbox.send");
  if (!check.ok) return check.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = sendSchema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
      .join(" ");
    return apiError(400, "VALIDATION_ERROR", message);
  }

  const supabase = createClient();

  const { data: conversation, error: conversationError } = await supabase
    .from("conversations")
    .select("id, channel, external_thread_id, last_inbound_at")
    .eq("id", params.id)
    .maybeSingle<ConversationRow>();
  if (conversationError) {
    return apiError(500, "DB_ERROR", conversationError.message);
  }
  if (!conversation) {
    return apiError(404, "NOT_FOUND", "Conversation not found.");
  }

  // Internal notes (spec 6.5): never sent to the customer, on any channel.
  if ("note" in parsed.data) {
    const { data: note, error: noteError } = await supabase
      .from("messages")
      .insert({
        conversation_id: conversation.id,
        direction: "outbound",
        sender: `agent:${check.auth.profile.id}`,
        type: "note",
        body: parsed.data.note,
        status: null,
        sent_at: new Date().toISOString(),
      })
      .select("id, direction, sender, type, body, media_url, status, sent_at, created_at")
      .single();
    if (noteError) return apiError(500, "DB_ERROR", noteError.message);

    return NextResponse.json({ ok: true, message: note });
  }

  if (conversation.channel !== "whatsapp") {
    return apiError(501, "NOT_IMPLEMENTED", `Sending on the '${conversation.channel}' channel is implemented in a later step.`);
  }

  if ("body" in parsed.data && !isWithinWhatsAppWindow(conversation.last_inbound_at)) {
    return apiError(
      409,
      "OUTSIDE_WINDOW",
      "More than 24h since the customer's last message — send an approved template instead.",
    );
  }

  const client = await getConnectedWhatsAppClient(createAdminClient());
  if (!client) {
    return apiError(400, "NOT_CONNECTED", "WhatsApp is not connected. Connect it in Settings → Integrations.");
  }

  let result: { id: string };
  let messageType: string;
  let messageBody: string;
  try {
    if ("body" in parsed.data) {
      result = await client.sendText(conversation.external_thread_id, parsed.data.body);
      messageType = "text";
      messageBody = parsed.data.body;
    } else {
      const { name, language, components } = parsed.data.template;
      result = await client.sendTemplate(
        conversation.external_thread_id,
        name,
        language,
        (components ?? []) as WhatsAppTemplateComponent[],
      );
      messageType = "template";
      messageBody = name;
    }
  } catch (error) {
    return apiError(502, "WHATSAPP_API_ERROR", error instanceof Error ? error.message : "Failed to send WhatsApp message.");
  }

  const sentAt = new Date().toISOString();
  const { data: message, error: insertError } = await supabase
    .from("messages")
    .insert({
      conversation_id: conversation.id,
      direction: "outbound",
      sender: `agent:${check.auth.profile.id}`,
      type: messageType,
      body: messageBody,
      external_message_id: result.id,
      status: "sent",
      sent_at: sentAt,
    })
    .select("id, direction, sender, type, body, media_url, status, sent_at, created_at")
    .single();
  if (insertError) {
    return apiError(500, "DB_ERROR", `Sent but failed to record the message: ${insertError.message}`);
  }

  await supabase
    .from("conversations")
    .update({ last_message_at: sentAt, last_message_preview: messageBody, status: "open" })
    .eq("id", conversation.id);

  return NextResponse.json({ ok: true, message });
}
