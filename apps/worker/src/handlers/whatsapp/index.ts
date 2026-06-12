import type { SupabaseClient } from "@supabase/supabase-js";
import { upsertCustomerByIdentity } from "@fabble/shared";

import { errMsg, extensionFromMime, getConnectedWhatsAppClient, log } from "./util";

// ---------------------------------------------------------------------------
// Minimal structural types for the WhatsApp Cloud API webhook payload
// (spec 5.3). Only the fields this handler reads are typed.
// ---------------------------------------------------------------------------

interface WhatsAppWebhookPayload {
  entry?: WhatsAppEntry[];
}

interface WhatsAppEntry {
  changes?: WhatsAppChange[];
}

interface WhatsAppChange {
  field?: string;
  value?: WhatsAppChangeValue;
}

interface WhatsAppChangeValue {
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: WhatsAppMessage[];
  statuses?: WhatsAppStatus[];
  message_template_id?: number | string;
  message_template_name?: string;
  message_template_language?: string;
  event?: string;
}

interface WhatsAppMediaObject {
  id?: string;
  mime_type?: string;
  caption?: string;
}

interface WhatsAppMessage {
  from?: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: WhatsAppMediaObject;
  video?: WhatsAppMediaObject;
  audio?: WhatsAppMediaObject;
  document?: WhatsAppMediaObject;
  sticker?: WhatsAppMediaObject;
  button?: { text?: string };
  interactive?: {
    button_reply?: { title?: string };
    list_reply?: { title?: string };
  };
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
}

interface WhatsAppStatus {
  id?: string;
  status?: string;
  timestamp?: string;
}

const MEDIA_TYPES = ["image", "video", "audio", "document", "sticker"] as const;
type MediaType = (typeof MEDIA_TYPES)[number];

/**
 * Dispatches a `whatsapp` webhook payload (spec 5.3). The payload may carry
 * several entries/changes per delivery, so every change is processed
 * regardless of the `topic` recorded for the job — `topic` (the first
 * change's `field`) only drives bookkeeping/dedup naming.
 */
export async function dispatchWhatsAppTopic(
  topic: string,
  payload: unknown,
  supabase: SupabaseClient,
): Promise<void> {
  const entries = (payload as WhatsAppWebhookPayload | null)?.entry ?? [];
  if (entries.length === 0) {
    log("warn", "whatsapp webhook payload had no entries, marking processed", { topic });
    return;
  }

  for (const entry of entries) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      switch (change.field) {
        case "messages":
          await processMessagesChange(value, supabase);
          break;
        case "message_template_status_update":
          await processTemplateStatusUpdate(value, supabase);
          break;
        default:
          log("warn", "unhandled whatsapp webhook field, marking processed", { field: change.field });
      }
    }
  }
}

/** Inbound messages + delivery-status receipts for our outbound messages (spec 5.3, 6.5). */
async function processMessagesChange(value: WhatsAppChangeValue, supabase: SupabaseClient): Promise<void> {
  const contactNameByWaId = new Map<string, string>();
  for (const contact of value.contacts ?? []) {
    if (contact.wa_id && contact.profile?.name) {
      contactNameByWaId.set(contact.wa_id, contact.profile.name);
    }
  }

  for (const message of value.messages ?? []) {
    await processInboundMessage(message, contactNameByWaId.get(message.from ?? ""), supabase);
  }

  for (const status of value.statuses ?? []) {
    await processStatusUpdate(status, supabase);
  }
}

/** Resolves the customer + conversation for an inbound message and stores it (spec 4.7, 5.3, 13.3). */
async function processInboundMessage(
  message: WhatsAppMessage,
  contactName: string | undefined,
  supabase: SupabaseClient,
): Promise<void> {
  const waId = message.from;
  const externalMessageId = message.id;
  if (!waId || !externalMessageId) {
    log("warn", "inbound whatsapp message missing from/id, skipping");
    return;
  }

  let customerId: string;
  try {
    customerId = await upsertCustomerByIdentity(supabase, {
      wa_id: waId,
      full_name: contactName ?? null,
      source: "whatsapp",
    });
  } catch (error) {
    log("error", "failed to resolve customer identity for inbound whatsapp message", { error: errMsg(error) });
    return;
  }

  const sentAt = message.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : new Date().toISOString();
  const { type } = message;
  let body: string | null = null;

  if (type === "text") {
    body = message.text?.body ?? null;
  } else if (type && MEDIA_TYPES.includes(type as MediaType)) {
    body = message[type as MediaType]?.caption ?? null;
  } else if (type === "button") {
    body = message.button?.text ?? null;
  } else if (type === "interactive") {
    body = message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? null;
  } else if (type === "location") {
    const loc = message.location;
    body = loc ? (loc.name ?? loc.address ?? `${loc.latitude},${loc.longitude}`) : null;
  }

  const conversationId = await upsertWhatsAppConversation(supabase, {
    customerId,
    waId,
    preview: body ?? (type ? `[${type}]` : null),
    occurredAt: sentAt,
  });
  if (!conversationId) return;

  let mediaUrl: string | null = null;
  if (type && MEDIA_TYPES.includes(type as MediaType)) {
    mediaUrl = await downloadAndStoreMedia(
      message[type as MediaType]?.id,
      conversationId,
      externalMessageId,
      supabase,
    );
  }

  const { error } = await supabase.from("messages").upsert(
    {
      conversation_id: conversationId,
      direction: "inbound",
      sender: "customer",
      type: type ?? null,
      body,
      media_url: mediaUrl,
      external_message_id: externalMessageId,
      status: null,
      sent_at: sentAt,
    },
    { onConflict: "external_message_id", ignoreDuplicates: true },
  );
  if (error) {
    log("error", "failed to insert inbound whatsapp message", { error: error.message });
  }
}

/** Finds-or-creates the `conversations` row for a WhatsApp thread and bumps its inbox bookkeeping. */
async function upsertWhatsAppConversation(
  supabase: SupabaseClient,
  args: { customerId: string; waId: string; preview: string | null; occurredAt: string },
): Promise<string | null> {
  const { data: existing, error: selectError } = await supabase
    .from("conversations")
    .select("id, unread_count")
    .eq("channel", "whatsapp")
    .eq("external_thread_id", args.waId)
    .maybeSingle<{ id: string; unread_count: number }>();
  if (selectError) {
    log("error", "failed to look up whatsapp conversation", { error: selectError.message });
    return null;
  }

  if (existing) {
    const { error } = await supabase
      .from("conversations")
      .update({
        customer_id: args.customerId,
        last_message_at: args.occurredAt,
        last_inbound_at: args.occurredAt,
        last_message_preview: args.preview,
        unread_count: existing.unread_count + 1,
        status: "open",
      })
      .eq("id", existing.id);
    if (error) {
      log("error", "failed to update whatsapp conversation", { error: error.message });
      return null;
    }
    return existing.id;
  }

  const { data, error } = await supabase
    .from("conversations")
    .insert({
      customer_id: args.customerId,
      channel: "whatsapp",
      external_thread_id: args.waId,
      status: "open",
      last_message_at: args.occurredAt,
      last_inbound_at: args.occurredAt,
      last_message_preview: args.preview,
      unread_count: 1,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) {
    log("error", "failed to insert whatsapp conversation", { error: error?.message ?? "no row returned" });
    return null;
  }
  return data.id;
}

/** Downloads inbound media from Graph API and re-hosts it in the `whatsapp-media` bucket (spec 13.3). */
async function downloadAndStoreMedia(
  mediaId: string | undefined,
  conversationId: string,
  externalMessageId: string,
  supabase: SupabaseClient,
): Promise<string | null> {
  if (!mediaId) return null;

  const client = await getConnectedWhatsAppClient(supabase);
  if (!client) {
    log("warn", "whatsapp not connected, skipping media download", { conversationId });
    return null;
  }

  try {
    const { url, mimeType } = await client.getMediaUrl(mediaId);
    const bytes = await client.downloadMedia(url);
    const path = `${conversationId}/${externalMessageId}${extensionFromMime(mimeType)}`;
    const { error } = await supabase.storage
      .from("whatsapp-media")
      .upload(path, bytes, { contentType: mimeType ?? undefined, upsert: true });
    if (error) {
      log("error", "failed to upload whatsapp media to storage", { error: error.message });
      return null;
    }
    return path;
  } catch (error) {
    log("error", "failed to download whatsapp media", { error: errMsg(error) });
    return null;
  }
}

/** Updates `messages.status` for an outbound message from a delivery-status receipt (spec 5.3). */
async function processStatusUpdate(status: WhatsAppStatus, supabase: SupabaseClient): Promise<void> {
  if (!status.id || !status.status) return;

  const { error } = await supabase
    .from("messages")
    .update({ status: status.status })
    .eq("external_message_id", status.id);
  if (error) {
    log("error", "failed to update whatsapp message status", { error: error.message });
  }
}

/** Mirrors a template approval/rejection event into `wa_templates` (spec 5.3, 6.8). */
async function processTemplateStatusUpdate(value: WhatsAppChangeValue, supabase: SupabaseClient): Promise<void> {
  const metaTemplateId = value.message_template_id != null ? String(value.message_template_id) : null;
  const name = value.message_template_name ?? null;
  if (!metaTemplateId && !name) return;

  const { data: existing, error: selectError } = await supabase
    .from("wa_templates")
    .select("id")
    .eq("meta_template_id", metaTemplateId ?? "")
    .maybeSingle<{ id: string }>();
  if (selectError) {
    log("error", "failed to look up wa_template", { error: selectError.message });
    return;
  }

  if (existing) {
    const { error } = await supabase
      .from("wa_templates")
      .update({ status: value.event ?? null })
      .eq("id", existing.id);
    if (error) log("error", "failed to update wa_template status", { error: error.message });
    return;
  }

  const { error } = await supabase.from("wa_templates").insert({
    name,
    language: value.message_template_language ?? null,
    meta_template_id: metaTemplateId,
    status: value.event ?? null,
  });
  if (error) log("error", "failed to insert wa_template", { error: error.message });
}
