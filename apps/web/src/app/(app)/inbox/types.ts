/** Shared types for the Unified Inbox (spec 6.5). */

export type ConversationStatus = "open" | "pending" | "resolved" | "snoozed";
export type ConversationChannel = "whatsapp" | "instagram" | "facebook" | "manychat";

export interface ConversationCustomer {
  id: string;
  full_name: string | null;
  phone: string | null;
}

export interface ConversationListItem {
  id: string;
  channel: ConversationChannel;
  external_thread_id: string;
  status: ConversationStatus;
  assigned_to: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  last_inbound_at: string | null;
  customers: ConversationCustomer | null;
}

export interface Teammate {
  id: string;
  full_name: string | null;
}

export interface Message {
  id: string;
  direction: "inbound" | "outbound";
  sender: string;
  type: string;
  body: string | null;
  media_url: string | null;
  status: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface RecentOrder {
  id: string;
  order_number: string;
  status: string;
  channel: string;
  total: number | string;
  created_at: string;
}

export interface ConversationDetail {
  id: string;
  channel: ConversationChannel;
  external_thread_id: string;
  status: ConversationStatus;
  assigned_to: string | null;
  last_inbound_at: string | null;
  unread_count: number;
  customer_id: string | null;
  customers: ConversationCustomer | null;
}

export interface WaTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  body: string;
  variables: string[];
  meta_template_id: string | null;
  status: string;
  updated_at: string;
}

export interface CannedResponse {
  id: string;
  title: string;
  body: string;
  language: "en" | "ur";
  created_at: string;
}

export const CONVERSATION_STATUSES: ConversationStatus[] = ["open", "pending", "resolved", "snoozed"];
export const CONVERSATION_CHANNELS: ConversationChannel[] = ["whatsapp", "instagram", "facebook", "manychat"];

export const CONVERSATION_STATUS_LABELS: Record<ConversationStatus, string> = {
  open: "Open",
  pending: "Pending",
  resolved: "Resolved",
  snoozed: "Snoozed",
};

export const CONVERSATION_CHANNEL_LABELS: Record<ConversationChannel, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  facebook: "Facebook",
  manychat: "ManyChat",
};

export async function patchJson<T = unknown>(
  url: string,
  body: unknown,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: { message?: string } })
      | { error?: { message?: string } }
      | null;
    if (!response.ok) {
      return { ok: false, error: payload?.error?.message ?? `Request failed (${response.status}).` };
    }
    return { ok: true, data: payload as T };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

export async function postJson<T = unknown>(
  url: string,
  body: unknown,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: { message?: string } })
      | { error?: { message?: string } }
      | null;
    if (!response.ok) {
      return { ok: false, error: payload?.error?.message ?? `Request failed (${response.status}).` };
    }
    return { ok: true, data: payload as T };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}
