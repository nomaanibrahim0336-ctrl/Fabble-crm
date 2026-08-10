import type { SupabaseClient } from "@supabase/supabase-js";
import { isWithinWhatsAppWindow, type WhatsAppTemplateComponent } from "@fabble/shared";

import { enqueueInboxSyncOnActivity } from "@/lib/inbox-always-live";
import { createAdminClient } from "@/lib/supabase/server";
import { getConnectedWhatsAppClient } from "@/lib/whatsapp/client";

export interface OutboundConversation {
  id: string;
  channel: string;
  external_thread_id: string;
  last_inbound_at: string | null;
}

export type OutboundPayload =
  | { body: string }
  | { template: { name: string; language: string; components?: WhatsAppTemplateComponent[] } };

export type SendOutboundResult =
  | { ok: true; message: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string };

/**
 * Sends one outbound WhatsApp message on `conversation` and records it on
 * `messages` (bumping `conversations`' preview/status). Shared by the inbox
 * composer (`/api/conversations/[id]/messages`) and any other "send
 * WhatsApp" entry point (e.g. the order detail quick-send).
 */
export async function sendOutboundWhatsAppMessage(
  supabase: SupabaseClient,
  conversation: OutboundConversation,
  payload: OutboundPayload,
  agentId: string,
): Promise<SendOutboundResult> {
  if (conversation.channel !== "whatsapp") {
    return {
      ok: false,
      status: 501,
      code: "NOT_IMPLEMENTED",
      message: `Sending on the '${conversation.channel}' channel is implemented in a later step.`,
    };
  }

  if ("body" in payload && !isWithinWhatsAppWindow(conversation.last_inbound_at)) {
    return {
      ok: false,
      status: 409,
      code: "OUTSIDE_WINDOW",
      message: "More than 24h since the customer's last message — send an approved template instead.",
    };
  }

  const client = await getConnectedWhatsAppClient(createAdminClient());
  if (!client) {
    return {
      ok: false,
      status: 400,
      code: "NOT_CONNECTED",
      message: "WhatsApp is not connected. Connect it in Settings → Integrations.",
    };
  }

  let result: { id: string };
  let messageType: string;
  let messageBody: string;
  try {
    if ("body" in payload) {
      result = await client.sendText(conversation.external_thread_id, payload.body);
      messageType = "text";
      messageBody = payload.body;
    } else {
      const { name, language, components } = payload.template;
      result = await client.sendTemplate(conversation.external_thread_id, name, language, components ?? []);
      messageType = "template";
      messageBody = name;
    }
  } catch (error) {
    return {
      ok: false,
      status: 502,
      code: "WHATSAPP_API_ERROR",
      message: error instanceof Error ? error.message : "Failed to send WhatsApp message.",
    };
  }

  const sentAt = new Date().toISOString();
  const { data: message, error: insertError } = await supabase
    .from("messages")
    .insert({
      conversation_id: conversation.id,
      direction: "outbound",
      sender: `agent:${agentId}`,
      type: messageType,
      body: messageBody,
      external_message_id: result.id,
      status: "sent",
      sent_at: sentAt,
    })
    .select("id, direction, sender, type, body, media_url, status, sent_at, created_at")
    .single();
  if (insertError) {
    return {
      ok: false,
      status: 500,
      code: "DB_ERROR",
      message: `Sent but failed to record the message: ${insertError.message}`,
    };
  }

  await supabase
    .from("conversations")
    .update({ last_message_at: sentAt, last_message_preview: messageBody, status: "open" })
    .eq("id", conversation.id);

  void enqueueInboxSyncOnActivity();

  return { ok: true, message };
}
