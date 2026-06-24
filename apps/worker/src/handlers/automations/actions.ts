import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import {
  buildTemplateBodyParameters,
  canTransitionOrderStatus,
  messageSendJobName,
  MESSAGE_SEND_JOB_OPTIONS,
  type AutomationAction,
  type AutomationContext,
  type MessageSendJob,
  type OrderStatus,
  type WhatsAppTemplateComponent,
} from "@fabble/shared";

import { getConnectedWhatsAppClient } from "../whatsapp/util";
import { ensureConversation, getConnectedManyChatClient } from "./util";

/**
 * Executes one automation action against the given trigger context (spec
 * 6.8). Throws on failure — the caller logs the failure to `automation_runs`
 * and stops the rule. `wait` is handled by the engine loop, not here.
 */
export async function runAutomationAction(
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob>,
  action: AutomationAction,
  context: AutomationContext,
): Promise<void> {
  switch (action.type) {
    case "send_wa_template":
      return sendWaTemplate(supabase, messageSendQueue, action, context);
    case "trigger_manychat_flow":
      return triggerManyChatFlow(supabase, action, context);
    case "add_tag":
      return addCustomerTag(supabase, action, context);
    case "change_status":
      return changeOrderStatus(supabase, action, context);
    case "notify_team":
      return postInternalNote(supabase, action, context, "Automation");
    case "create_task":
      return postInternalNote(supabase, action, context, "Task");
    case "wait":
      return;
    default:
      throw new Error(`Unknown automation action type: '${(action as { type: string }).type}'.`);
  }
}

function requirePhone(context: AutomationContext): string {
  if (!context.phone) throw new Error("Customer has no phone number on file.");
  return String(context.phone);
}

async function sendWaTemplate(
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob>,
  action: AutomationAction,
  context: AutomationContext,
): Promise<void> {
  if (!action.template) throw new Error("'send_wa_template' action requires a 'template' name.");
  const phone = requirePhone(context);

  const { data: template, error } = await supabase
    .from("wa_templates")
    .select("name, language, variables")
    .eq("name", action.template)
    .maybeSingle<{ name: string; language: string | null; variables: string[] | null }>();
  if (error) throw new Error(error.message);
  if (!template) {
    throw new Error(`WhatsApp template '${action.template}' not found — sync templates in Settings → Templates.`);
  }

  const client = await getConnectedWhatsAppClient(supabase);
  if (!client) throw new Error("WhatsApp is not connected.");

  const parameters = buildTemplateBodyParameters(template.variables, context);
  const components: WhatsAppTemplateComponent[] =
    parameters.length > 0 ? [{ type: "body", parameters }] : [];

  const conversationId = await ensureConversation(
    supabase,
    "whatsapp",
    context.customer_id ? String(context.customer_id) : null,
    phone,
  );

  const { data: message, error: insertError } = await supabase
    .from("messages")
    .insert({
      conversation_id: conversationId,
      direction: "outbound",
      sender: "automation",
      type: "template",
      body: template.name,
      template_language: template.language ?? "en",
      template_components: components,
      status: "pending",
    })
    .select("id")
    .single<{ id: string }>();
  if (insertError) throw new Error(insertError.message);

  await messageSendQueue.add(
    messageSendJobName("whatsapp"),
    { messageId: message.id },
    { ...MESSAGE_SEND_JOB_OPTIONS, jobId: message.id },
  );
}

async function triggerManyChatFlow(
  supabase: SupabaseClient,
  action: AutomationAction,
  context: AutomationContext,
): Promise<void> {
  if (!action.flow_ns) throw new Error("'trigger_manychat_flow' action requires a 'flow_ns'.");
  const phone = requirePhone(context);

  const client = await getConnectedManyChatClient(supabase);
  if (!client) throw new Error("ManyChat is not connected.");

  const subscriber = await client.findSubscriberByPhone(phone);
  if (!subscriber) throw new Error("No ManyChat subscriber found for this customer's phone.");

  await client.sendFlow(subscriber.id, action.flow_ns);
}

async function addCustomerTag(
  supabase: SupabaseClient,
  action: AutomationAction,
  context: AutomationContext,
): Promise<void> {
  if (!action.tag) throw new Error("'add_tag' action requires a 'tag'.");
  if (!context.customer_id) throw new Error("This trigger has no associated customer.");

  const { data: customer, error } = await supabase
    .from("customers")
    .select("tags")
    .eq("id", context.customer_id)
    .maybeSingle<{ tags: string[] | null }>();
  if (error) throw new Error(error.message);

  const tags = new Set(customer?.tags ?? []);
  tags.add(action.tag);

  const { error: updateError } = await supabase
    .from("customers")
    .update({ tags: Array.from(tags) })
    .eq("id", context.customer_id);
  if (updateError) throw new Error(updateError.message);
}

async function changeOrderStatus(
  supabase: SupabaseClient,
  action: AutomationAction,
  context: AutomationContext,
): Promise<void> {
  if (!action.status) throw new Error("'change_status' action requires a 'status'.");
  if (!context.order_id) throw new Error("This trigger has no associated order.");

  const from = String(context.status) as OrderStatus;
  const to = action.status as OrderStatus;
  if (!canTransitionOrderStatus(from, to)) {
    throw new Error(`Order in status '${from}' cannot transition to '${to}'.`);
  }

  const { error } = await supabase.from("orders").update({ status: to }).eq("id", context.order_id);
  if (error) throw new Error(error.message);

  await supabase.from("order_timeline").insert({
    order_id: context.order_id,
    event: "status_changed",
    detail: { from, to, source: "automation" },
    actor: "automation",
  });
}

/** Backs both `notify_team` and `create_task` — posts an internal note on the customer's conversation. */
async function postInternalNote(
  supabase: SupabaseClient,
  action: AutomationAction,
  context: AutomationContext,
  label: string,
): Promise<void> {
  const phone = requirePhone(context);
  const message = action.message?.trim() || `Automation triggered for order ${context.order_number ?? ""}`.trim();

  const conversationId = await ensureConversation(
    supabase,
    "whatsapp",
    context.customer_id ? String(context.customer_id) : null,
    phone,
  );

  const { error } = await supabase.from("messages").insert({
    conversation_id: conversationId,
    direction: "outbound",
    sender: "automation",
    type: "note",
    body: `[${label}] ${message}`,
    status: null,
    sent_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}
