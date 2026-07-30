import type { SupabaseClient } from "@supabase/supabase-js";
import type { Queue } from "bullmq";
import {
  messageSendJobName,
  MESSAGE_SEND_JOB_OPTIONS,
  type MessageSendJob,
  type WhatsAppTemplateComponent,
} from "@fabble/shared";

import { ensureConversation } from "../automations/util";
import type { FulfillmentOrderContext } from "./state";

/**
 * The n-th `{{n}}` template placeholder maps to the n-th field here — mirrors
 * `AUTOMATION_TEMPLATE_VARIABLE_FIELDS` in packages/shared/src/automations.ts,
 * extended with `tracking_url` promoted earlier since courier/dispatch
 * templates in this workflow lean on it more than the generic engine's do.
 */
const TEMPLATE_VARIABLE_FIELDS: (keyof FulfillmentOrderContext)[] = [
  "customer_name",
  "order_number",
  "total",
  "cn_number",
  "courier",
  "tracking_url",
  "shipping_city",
];

function buildBodyParameters(
  variables: string[] | null | undefined,
  context: FulfillmentOrderContext,
): { type: "text"; text: string }[] {
  const count = variables?.length ?? 0;
  const params: { type: "text"; text: string }[] = [];
  for (let i = 0; i < count; i++) {
    const field = TEMPLATE_VARIABLE_FIELDS[i];
    const value = field ? context[field] : null;
    params.push({ type: "text", text: value == null ? "" : String(value) });
  }
  return params;
}

/**
 * Sends an approved WhatsApp template message for this workflow — same
 * write-a-`messages`-row-then-enqueue mechanism as the generic automation
 * engine's `send_wa_template` action (apps/worker/src/handlers/automations/actions.ts),
 * kept as its own small copy here rather than a shared import so this
 * workflow's messaging never silently changes behavior if the generic
 * engine's action is edited for unrelated reasons.
 */
export async function sendFulfillmentTemplate(
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob>,
  context: FulfillmentOrderContext,
  templateName: string,
): Promise<void> {
  if (!context.phone) throw new Error(`Order ${context.order_number ?? context.order_id} has no phone on file.`);

  const { data: template, error } = await supabase
    .from("wa_templates")
    .select("name, language, variables")
    .eq("name", templateName)
    .maybeSingle<{ name: string; language: string | null; variables: string[] | null }>();
  if (error) throw new Error(error.message);
  if (!template) {
    throw new Error(`WhatsApp template '${templateName}' not found — sync templates in Settings → Templates.`);
  }

  const parameters = buildBodyParameters(template.variables, context);
  const components: WhatsAppTemplateComponent[] = parameters.length > 0 ? [{ type: "body", parameters }] : [];

  const conversationId = await ensureConversation(supabase, "whatsapp", context.customer_id, context.phone);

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

/**
 * Sends a plain-text acknowledgement (not a template) — used only for
 * lightweight replies-to-a-reply ("courier will retry tomorrow") sent inside
 * WhatsApp's 24h customer-service window that a template doesn't need to
 * open, per Meta's messaging policy (templates are required to *initiate*
 * contact outside that window, not to reply within it).
 */
export async function sendFulfillmentText(
  supabase: SupabaseClient,
  messageSendQueue: Queue<MessageSendJob>,
  context: FulfillmentOrderContext,
  text: string,
): Promise<void> {
  if (!context.phone) throw new Error(`Order ${context.order_number ?? context.order_id} has no phone on file.`);

  const conversationId = await ensureConversation(supabase, "whatsapp", context.customer_id, context.phone);

  const { data: message, error: insertError } = await supabase
    .from("messages")
    .insert({
      conversation_id: conversationId,
      direction: "outbound",
      sender: "automation",
      type: "text",
      body: text,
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
