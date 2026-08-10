import type { Processor, Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MessageSendJob, SyncQueueJob, WhatsAppTemplateComponent } from "@fabble/shared";

import { getServiceClient } from "../../supabase";
import { enqueueInboxSyncOnActivity } from "../inbox-always-live";
import { errMsg, getConnectedWhatsAppClient, log } from "../whatsapp/util";

interface ConversationInfo {
  channel: string;
  external_thread_id: string;
}

interface PendingMessageRow {
  id: string;
  conversation_id: string;
  type: string | null;
  body: string | null;
  template_language: string | null;
  template_components: WhatsAppTemplateComponent[] | null;
  status: string | null;
  conversations: ConversationInfo | ConversationInfo[] | null;
}

/**
 * Builds the `message-send` queue processor (spec 6.9): delivers one
 * already-stored `messages` row over the channel its conversation belongs
 * to, then records the outcome.
 *
 * Producers (the `send_wa_template` automation action today) insert the row
 * as `status='pending'` with everything needed to send, then enqueue with
 * `jobId: messageId`. This processor is the only place that actually calls
 * the Graph API for those rows — retries on transient failure are handled by
 * BullMQ's backoff, not by re-running the producer.
 */
export function createProcessMessageSend(
  syncJobsQueue?: Queue<SyncQueueJob>,
): Processor<MessageSendJob> {
  return async (job) => {
    const supabase = getServiceClient();
    // BullMQ increments attemptsMade only after this call returns/throws, so
    // during the processor it is the count of attempts already made before
    // this one — (attemptsMade + 1) is the 1-indexed number of this attempt.
    const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await processMessageSend(supabase, job.data.messageId, isLastAttempt, syncJobsQueue);
  };
}

async function processMessageSend(
  supabase: SupabaseClient,
  messageId: string,
  isLastAttempt: boolean,
  syncJobsQueue?: Queue<SyncQueueJob>,
): Promise<void> {
  const { data: message, error } = await supabase
    .from("messages")
    .select(
      "id, conversation_id, type, body, template_language, template_components, status, conversations(channel, external_thread_id)",
    )
    .eq("id", messageId)
    .maybeSingle<PendingMessageRow>();
  if (error) throw new Error(error.message);

  if (!message) {
    log("warn", "message-send: row not found, skipping", { messageId });
    return;
  }
  // Idempotency: a redelivered/duplicate job for a row already resolved
  // (sent on a prior attempt, or permanently failed) is a no-op — only a
  // row still 'pending' should ever reach the Graph API.
  if (message.status !== "pending") {
    log("info", "message-send: row already resolved, skipping", { messageId, status: message.status });
    return;
  }

  const conversation = Array.isArray(message.conversations) ? message.conversations[0] ?? null : message.conversations;
  if (!conversation || conversation.channel !== "whatsapp") {
    await markFailed(supabase, messageId, `Unsupported channel for queued send: ${conversation?.channel ?? "unknown"}`);
    return;
  }

  const client = await getConnectedWhatsAppClient(supabase);
  if (!client) {
    // Not transient on the timescale of BullMQ retries — fail without
    // throwing so the job doesn't keep retrying a disconnected integration.
    await markFailed(supabase, messageId, "WhatsApp is not connected.");
    return;
  }

  try {
    const result =
      message.type === "template"
        ? await client.sendTemplate(
            conversation.external_thread_id,
            message.body ?? "",
            message.template_language ?? "en",
            message.template_components ?? [],
          )
        : await client.sendText(conversation.external_thread_id, message.body ?? "");

    const sentAt = new Date().toISOString();
    const { error: updateError } = await supabase
      .from("messages")
      .update({ external_message_id: result.id, status: "sent", sent_at: sentAt, error: null })
      .eq("id", messageId);
    if (updateError) throw new Error(updateError.message);

    await supabase
      .from("conversations")
      .update({ last_message_at: sentAt, last_message_preview: message.body, status: "open" })
      .eq("id", message.conversation_id);

    if (syncJobsQueue) {
      await enqueueInboxSyncOnActivity(supabase, syncJobsQueue);
    }
  } catch (sendError) {
    const reason = errMsg(sendError);
    // Only mark the row 'failed' once BullMQ has exhausted its retries.
    // Setting status='failed' on an attempt that will still be retried would
    // make the next attempt's idempotency check above (status !== 'pending')
    // skip it — the row would keep the 'failed' status permanently even
    // though no further send was ever attempted. On a retryable attempt the
    // row stays 'pending' (error is still recorded for visibility) so the
    // BullMQ-scheduled retry actually reaches the Graph API.
    await supabase
      .from("messages")
      .update(isLastAttempt ? { status: "failed", error: reason } : { error: reason })
      .eq("id", messageId);
    // Rethrow so BullMQ retries per MESSAGE_SEND_JOB_OPTIONS' backoff.
    throw sendError;
  }
}

async function markFailed(supabase: SupabaseClient, messageId: string, reason: string): Promise<void> {
  await supabase.from("messages").update({ status: "failed", error: reason }).eq("id", messageId);
  log("warn", "message-send: failed without retry", { messageId, reason });
}
