import { NextResponse } from "next/server";
import { z } from "zod";
import { isWithinWhatsAppWindow } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";
import { sendOutboundWhatsAppMessage, type OutboundConversation } from "@/lib/whatsapp/send-outbound";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

interface CustomerRow {
  id: string;
  phone: string | null;
}

/**
 * Loads the customer's WhatsApp thread (channel='whatsapp',
 * external_thread_id=phone), or `null` if no conversation has been opened
 * with them yet on this channel.
 */
async function loadCustomer(
  supabase: ReturnType<typeof createClient>,
  customerId: string,
): Promise<{ customer: CustomerRow; conversation: OutboundConversation | null } | null> {
  const { data: customer } = await supabase
    .from("customers")
    .select("id, phone")
    .eq("id", customerId)
    .maybeSingle<CustomerRow>();
  if (!customer) return null;

  let conversation: OutboundConversation | null = null;
  if (customer.phone) {
    const { data } = await supabase
      .from("conversations")
      .select("id, channel, external_thread_id, last_inbound_at")
      .eq("channel", "whatsapp")
      .eq("external_thread_id", customer.phone)
      .maybeSingle<OutboundConversation>();
    conversation = data ?? null;
  }

  return { customer, conversation };
}

/**
 * GET /api/customers/:id/whatsapp — context for the order/customer page's
 * "Send WhatsApp" quick-send dialog: whether the customer has a phone on
 * file, whether a conversation already exists, and whether a free-text
 * reply is allowed (within the 24h customer-service window) or a template
 * is required.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("inbox.send");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const loaded = await loadCustomer(supabase, params.id);
  if (!loaded) return apiError(404, "NOT_FOUND", "Customer not found.");

  return NextResponse.json({
    phone: loaded.customer.phone,
    conversation_id: loaded.conversation?.id ?? null,
    within_whatsapp_window: loaded.conversation ? isWithinWhatsAppWindow(loaded.conversation.last_inbound_at) : false,
  });
}

const sendSchema = z.union([
  z.strictObject({ body: z.string().trim().min(1, "Message body is required.") }),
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
 * POST /api/customers/:id/whatsapp — quick-send a WhatsApp message to a
 * customer directly from their order/customer page, without visiting the
 * Inbox first. Finds (or opens) the customer's WhatsApp thread by phone
 * number, then delegates to the same send/record path as the Inbox composer.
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
  const loaded = await loadCustomer(supabase, params.id);
  if (!loaded) return apiError(404, "NOT_FOUND", "Customer not found.");
  if (!loaded.customer.phone) {
    return apiError(400, "NO_PHONE", "This customer has no phone number on file.");
  }

  let conversation = loaded.conversation;
  if (!conversation) {
    const { data: created, error: createError } = await supabase
      .from("conversations")
      .insert({
        customer_id: loaded.customer.id,
        channel: "whatsapp",
        external_thread_id: loaded.customer.phone,
        status: "open",
      })
      .select("id, channel, external_thread_id, last_inbound_at")
      .single<OutboundConversation>();
    if (createError) return apiError(500, "DB_ERROR", createError.message);
    conversation = created;
  }

  const result = await sendOutboundWhatsAppMessage(supabase, conversation, parsed.data, check.auth.profile.id);
  if (!result.ok) {
    return apiError(result.status, result.code, result.message);
  }

  return NextResponse.json({ ok: true, message: result.message, conversation_id: conversation.id });
}
