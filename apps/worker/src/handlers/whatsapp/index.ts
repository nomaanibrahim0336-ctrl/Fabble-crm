import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import { z } from "zod";
import { isFulfillmentButtonPayload, upsertCustomerByIdentity, type MessageSendJob } from "@fabble/shared";

import { handleFulfillmentButtonReplyEvent } from "../fulfillment-automation";
import { errMsg, extensionFromMime, getConnectedWhatsAppClient, log } from "./util";

// ---------------------------------------------------------------------------
// Schema for the WhatsApp Cloud API webhook payload (spec 5.3). `.passthrough()`
// everywhere Meta could add fields we don't read yet — we only assert the
// shape of what this handler actually consumes, not the full Graph API
// contract, so additive changes on Meta's side never break ingestion.
// ---------------------------------------------------------------------------

const mediaObjectSchema = z
  .object({ id: z.string().optional(), mime_type: z.string().optional(), caption: z.string().optional() })
  .passthrough();

const whatsAppMessageSchema = z
  .object({
    from: z.string().optional(),
    id: z.string().optional(),
    timestamp: z.string().optional(),
    type: z.string().optional(),
    text: z.object({ body: z.string().optional() }).passthrough().optional(),
    image: mediaObjectSchema.optional(),
    video: mediaObjectSchema.optional(),
    audio: mediaObjectSchema.optional(),
    document: mediaObjectSchema.optional(),
    sticker: mediaObjectSchema.optional(),
    button: z.object({ text: z.string().optional(), payload: z.string().optional() }).passthrough().optional(),
    interactive: z
      .object({
        button_reply: z.object({ id: z.string().optional(), title: z.string().optional() }).passthrough().optional(),
        list_reply: z.object({ id: z.string().optional(), title: z.string().optional() }).passthrough().optional(),
      })
      .passthrough()
      .optional(),
    location: z
      .object({
        latitude: z.number().optional(),
        longitude: z.number().optional(),
        name: z.string().optional(),
        address: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const whatsAppStatusSchema = z
  .object({ id: z.string().optional(), status: z.string().optional(), timestamp: z.string().optional() })
  .passthrough();

const whatsAppChangeValueSchema = z
  .object({
    contacts: z
      .array(z.object({ profile: z.object({ name: z.string().optional() }).passthrough().optional(), wa_id: z.string().optional() }).passthrough())
      .optional(),
    messages: z.array(whatsAppMessageSchema).optional(),
    statuses: z.array(whatsAppStatusSchema).optional(),
    message_template_id: z.union([z.number(), z.string()]).optional(),
    message_template_name: z.string().optional(),
    message_template_language: z.string().optional(),
    event: z.string().optional(),
  })
  .passthrough();

const whatsAppChangeSchema = z
  .object({ field: z.string().optional(), value: whatsAppChangeValueSchema.optional() })
  .passthrough();

const whatsAppEntrySchema = z.object({ changes: z.array(whatsAppChangeSchema).optional() }).passthrough();

const whatsAppWebhookPayloadSchema = z.object({ entry: z.array(whatsAppEntrySchema).optional() }).passthrough();

type WhatsAppMessage = z.infer<typeof whatsAppMessageSchema>;
type WhatsAppChangeValue = z.infer<typeof whatsAppChangeValueSchema>;
type WhatsAppStatus = z.infer<typeof whatsAppStatusSchema>;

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
  messageSendQueue?: Queue<MessageSendJob>,
  syncJobsQueue?: Queue<import("@fabble/shared").SyncQueueJob>,
): Promise<void> {
  const parsed = whatsAppWebhookPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    log("warn", "whatsapp webhook payload failed schema validation, marking processed", {
      topic,
      issues: parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    });
    return;
  }

  const entries = parsed.data.entry ?? [];
  if (entries.length === 0) {
    log("warn", "whatsapp webhook payload had no entries, marking processed", { topic });
    return;
  }

  for (const entry of entries) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      switch (change.field) {
        case "messages":
          await processMessagesChange(value, supabase, messageSendQueue, syncJobsQueue);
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
async function processMessagesChange(
  value: WhatsAppChangeValue,
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob> | undefined,
  syncJobsQueue?: Queue<import("@fabble/shared").SyncQueueJob>,
): Promise<void> {
  const contactNameByWaId = new Map<string, string>();
  for (const contact of value.contacts ?? []) {
    if (contact.wa_id && contact.profile?.name) {
      contactNameByWaId.set(contact.wa_id, contact.profile.name);
    }
  }

  for (const message of value.messages ?? []) {
    await processInboundMessage(
      message,
      contactNameByWaId.get(message.from ?? ""),
      supabase,
      messageSendQueue,
      syncJobsQueue,
    );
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
  messageSendQueue: Queue<MessageSendJob> | undefined,
  syncJobsQueue?: Queue<import("@fabble/shared").SyncQueueJob>,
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
    // Previously logged and returned here, which let the job -- and the
    // webhook_events row -- report success even though the inbound message
    // was never stored (a silent, permanent data-loss path). Rethrow so the
    // job fails, BullMQ retries, and a persistent failure surfaces in
    // webhook_events.status='failed' instead of a false 'processed'.
    // upsertCustomerByIdentity is idempotent, so retrying is safe.
    log("error", "failed to resolve customer identity for inbound whatsapp message", { error: errMsg(error) });
    throw error;
  }

  const sentAt = message.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : new Date().toISOString();
  const { type } = message;
  let body: string | null = null;
  // The quick-reply button's fixed payload/id — not the human-readable title
  // above — is what the Order Fulfillment Automation correlates a reply
  // against (see FULFILLMENT_BUTTON_PAYLOADS in packages/shared). A template
  // quick-reply button arrives as `type: "button"` with `button.payload`; a
  // free-standing interactive message arrives as `type: "interactive"` with
  // `interactive.button_reply.id`.
  let buttonPayload: string | null = null;

  if (type === "text") {
    body = message.text?.body ?? null;
  } else if (type && MEDIA_TYPES.includes(type as MediaType)) {
    body = message[type as MediaType]?.caption ?? null;
  } else if (type === "button") {
    body = message.button?.text ?? null;
    buttonPayload = message.button?.payload ?? null;
  } else if (type === "interactive") {
    body = message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? null;
    buttonPayload = message.interactive?.button_reply?.id ?? null;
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
    // Same reasoning as the identity-resolution catch above: rethrow so
    // this doesn't silently report as processed. The upsert's
    // ignoreDuplicates:true already makes a retry safe.
    log("error", "failed to insert inbound whatsapp message", { error: error.message });
    throw new Error(error.message);
  }

  if (buttonPayload && isFulfillmentButtonPayload(buttonPayload) && messageSendQueue) {
    await handleFulfillmentButtonReplyEvent(
      supabase,
      messageSendQueue,
      customerId,
      buttonPayload,
      syncJobsQueue,
    );
  }
}

/** Finds-or-creates the `conversations` row for a WhatsApp thread and bumps its inbox bookkeeping. */
async function upsertWhatsAppConversation(
  supabase: SupabaseClient,
  args: { customerId: string; waId: string; preview: string | null; occurredAt: string },
): Promise<string | null> {
  // Atomic RPC (single INSERT ... ON CONFLICT DO UPDATE) — avoids the
  // select-then-write race a burst of concurrent inbound deliveries on the
  // same thread could otherwise hit on the (channel, external_thread_id)
  // unique constraint.
  const { data, error } = await supabase.rpc("upsert_inbound_conversation", {
    p_customer_id: args.customerId,
    p_channel: "whatsapp",
    p_external_thread_id: args.waId,
    p_preview: args.preview,
    p_occurred_at: args.occurredAt,
  });
  if (error || !data) {
    log("error", "failed to upsert whatsapp conversation", { error: error?.message ?? "no row returned" });
    return null;
  }
  return data;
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
