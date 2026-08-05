"use client";

import * as React from "react";
import { ArrowLeft, Facebook, Instagram, MessageCircle, Send, StickyNote } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

import {
  CONVERSATION_STATUSES,
  CONVERSATION_STATUS_LABELS,
  patchJson,
  postJson,
  type CannedResponse,
  type ConversationChannel,
  type ConversationDetail,
  type ConversationListItem,
  type Message,
  type Teammate,
  type WaTemplate,
} from "./types";

const CHANNEL_ICONS: Record<ConversationChannel, React.ComponentType<{ className?: string }>> = {
  whatsapp: MessageCircle,
  instagram: Instagram,
  facebook: Facebook,
  manychat: MessageCircle,
};

interface MessagesResponse {
  conversation: ConversationDetail;
  messages: Message[];
  recent_orders: unknown[];
  within_whatsapp_window: boolean;
}

function formatTime(value: string | null): string {
  if (!value) return "";
  return new Date(value).toLocaleString("en-PK", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface ThreadViewProps {
  conversation: ConversationListItem;
  canSend: boolean;
  teammates: Teammate[];
  onConversationPatch: (patch: Partial<ConversationListItem>) => void;
  onDetailChange: (detail: ConversationDetail | null) => void;
  /** Returns to the conversation list — shown as a back button on mobile. */
  onBack?: () => void;
}

export function ThreadView({
  conversation,
  canSend,
  teammates,
  onConversationPatch,
  onDetailChange,
  onBack,
}: ThreadViewProps) {
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [withinWindow, setWithinWindow] = React.useState(false);
  const [tab, setTab] = React.useState<"reply" | "template" | "note">("reply");
  const [composerText, setComposerText] = React.useState("");
  const [noteText, setNoteText] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [cannedResponses, setCannedResponses] = React.useState<CannedResponse[]>([]);
  const [templates, setTemplates] = React.useState<WaTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = React.useState("");
  const [templateValues, setTemplateValues] = React.useState<string[]>([]);
  const bottomRef = React.useRef<HTMLDivElement>(null);

  const isWhatsApp = conversation.channel === "whatsapp";
  const Icon = CHANNEL_ICONS[conversation.channel];

  // Load thread history + conversation detail.
  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setTab("reply");
    setComposerText("");
    setNoteText("");
    setSelectedTemplateId("");

    fetch(`/api/conversations/${conversation.id}/messages`)
      .then((res) => res.json() as Promise<MessagesResponse>)
      .then((data) => {
        if (cancelled) return;
        setMessages(data.messages ?? []);
        setWithinWindow(data.within_whatsapp_window);
        onDetailChange(data.conversation);
        if (data.conversation.unread_count === 0 && conversation.unread_count > 0) {
          onConversationPatch({ unread_count: 0 });
        }
        if (!isWhatsApp || (data.within_whatsapp_window === false)) {
          setTab(isWhatsApp ? "template" : "note");
        }
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load this conversation.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id]);

  // Canned responses (shared library, loaded once).
  React.useEffect(() => {
    fetch("/api/canned-responses")
      .then((res) => res.json() as Promise<{ canned_responses: CannedResponse[] }>)
      .then((data) => setCannedResponses(data.canned_responses ?? []))
      .catch(() => {});
  }, []);

  // Approved WhatsApp templates (loaded once, used for the template picker).
  React.useEffect(() => {
    if (!isWhatsApp) return;
    fetch("/api/wa-templates?status=APPROVED")
      .then((res) => res.json() as Promise<{ templates: WaTemplate[] }>)
      .then((data) => setTemplates(data.templates ?? []))
      .catch(() => {});
  }, [isWhatsApp]);

  // Realtime: append new messages as they arrive.
  React.useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`inbox-messages-${conversation.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conversation.id}` },
        async (payload) => {
          const row = payload.new as Message;
          if (row.media_url) {
            const { data: signed } = await supabase.storage
              .from("whatsapp-media")
              .createSignedUrl(row.media_url, 3600);
            row.media_url = signed?.signedUrl ?? null;
          }
          setMessages((prev) => (prev.some((m) => m.id === row.id) ? prev : [...prev, row]));
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversation.id]);

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const selectedTemplate = templates.find((t) => t.id === selectedTemplateId) ?? null;

  React.useEffect(() => {
    setTemplateValues(selectedTemplate ? selectedTemplate.variables.map(() => "") : []);
  }, [selectedTemplate]);

  async function handleStatusChange(status: string) {
    const result = await patchJson<{ conversation: ConversationListItem }>(`/api/conversations/${conversation.id}`, { status });
    if (result.ok) onConversationPatch({ status: status as ConversationListItem["status"] });
  }

  async function handleAssigneeChange(assignedTo: string) {
    const result = await patchJson<{ conversation: ConversationListItem }>(`/api/conversations/${conversation.id}`, {
      assigned_to: assignedTo || null,
    });
    if (result.ok) onConversationPatch({ assigned_to: assignedTo || null });
  }

  async function sendMessage(payload: Record<string, unknown>, preview: string) {
    setSending(true);
    setError(null);
    const result = await postJson<{ message: Message }>(`/api/conversations/${conversation.id}/messages`, payload);
    setSending(false);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    setMessages((prev) => (prev.some((m) => m.id === result.data.message.id) ? prev : [...prev, result.data.message]));
    if ("note" in payload === false) {
      onConversationPatch({ last_message_preview: preview, last_message_at: new Date().toISOString(), status: "open" });
    }
    return true;
  }

  async function handleSendReply() {
    const body = composerText.trim();
    if (!body) return;
    if (await sendMessage({ body }, body)) setComposerText("");
  }

  async function handleSendNote() {
    const note = noteText.trim();
    if (!note) return;
    if (await sendMessage({ note }, note)) setNoteText("");
  }

  async function handleSendTemplate() {
    if (!selectedTemplate) return;
    const components =
      selectedTemplate.variables.length > 0
        ? [
            {
              type: "body",
              parameters: templateValues.map((value) => ({ type: "text", text: value })),
            },
          ]
        : [];
    if (
      await sendMessage(
        { template: { name: selectedTemplate.name, language: selectedTemplate.language, components } },
        `Template: ${selectedTemplate.name}`,
      )
    ) {
      setSelectedTemplateId("");
    }
  }

  function insertCannedResponse(canned: CannedResponse) {
    setComposerText((prev) => (prev ? `${prev}\n${canned.body}` : canned.body));
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 border-b p-3">
        <div className="flex items-center gap-2">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to conversations"
              className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground lg:hidden"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}
          <Icon className="h-5 w-5 text-muted-foreground" />
          <div>
            <p className="text-sm font-semibold">
              {conversation.customers?.full_name || conversation.customers?.phone || "Unknown customer"}
            </p>
            <p className="text-xs text-muted-foreground">{conversation.customers?.phone ?? conversation.external_thread_id}</p>
          </div>
        </div>
        {canSend ? (
          <div className="flex items-center gap-2">
            <Select
              value={conversation.status}
              onChange={(e) => handleStatusChange(e.target.value)}
              className="h-9 w-32"
              aria-label="Conversation status"
            >
              {CONVERSATION_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {CONVERSATION_STATUS_LABELS[status]}
                </option>
              ))}
            </Select>
            <Select
              value={conversation.assigned_to ?? ""}
              onChange={(e) => handleAssigneeChange(e.target.value)}
              className="h-9 w-36"
              aria-label="Assigned to"
            >
              <option value="">Unassigned</option>
              {teammates.map((teammate) => (
                <option key={teammate.id} value={teammate.id}>
                  {teammate.full_name ?? "Unnamed"}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {loading ? (
          <p className="text-center text-sm text-muted-foreground">Loading…</p>
        ) : messages.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground">No messages yet.</p>
        ) : (
          <div className="space-y-3">
            {messages.map((message) => {
              if (message.type === "note") {
                return (
                  <div key={message.id} className="mx-auto max-w-[85%] rounded-md border border-yellow-300 bg-yellow-50 p-2 text-sm dark:border-yellow-900 dark:bg-yellow-950">
                    <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-yellow-700 dark:text-yellow-400">
                      <StickyNote className="h-3 w-3" /> Internal note · {message.sender}
                    </p>
                    <p className="whitespace-pre-wrap">{message.body}</p>
                    <p className="mt-1 text-right text-[10px] text-muted-foreground">{formatTime(message.sent_at ?? message.created_at)}</p>
                  </div>
                );
              }
              const isOutbound = message.direction === "outbound";
              return (
                <div key={message.id} className={cn("flex", isOutbound ? "justify-end" : "justify-start")}>
                  <div
                    className={cn(
                      "max-w-[75%] rounded-lg px-3 py-2 text-sm",
                      isOutbound ? "bg-primary text-primary-foreground" : "bg-muted",
                    )}
                  >
                    {message.type === "template" ? (
                      <p className="text-xs italic opacity-80">Template: {message.body}</p>
                    ) : message.media_url && (message.type === "image" || message.type === "sticker") ? (
                      <a href={message.media_url} target="_blank" rel="noreferrer">
                        <img
                          src={message.media_url}
                          alt={message.type}
                          className="max-h-48 max-w-full rounded-md object-contain"
                        />
                      </a>
                    ) : message.media_url ? (
                      <a href={message.media_url} target="_blank" rel="noreferrer" className="underline">
                        {message.body || "View attachment"}
                      </a>
                    ) : message.body ? (
                      <p className="whitespace-pre-wrap">{message.body}</p>
                    ) : (
                      <p className="italic opacity-70">{message.type ? `[${message.type}]` : "[empty message]"}</p>
                    )}
                    <div className="mt-1 flex items-center justify-end gap-1 text-[10px] opacity-70">
                      <span>{formatTime(message.sent_at ?? message.created_at)}</span>
                      {isOutbound && message.status ? <span>· {message.status}</span> : null}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {canSend ? (
        <div className="border-t p-3">
          {error ? <p className="mb-2 text-sm text-destructive">{error}</p> : null}

          <div className="mb-2 flex gap-1">
            {isWhatsApp && withinWindow ? (
              <Button size="sm" variant={tab === "reply" ? "default" : "outline"} onClick={() => setTab("reply")}>
                Reply
              </Button>
            ) : null}
            {isWhatsApp ? (
              <Button size="sm" variant={tab === "template" ? "default" : "outline"} onClick={() => setTab("template")}>
                Template
              </Button>
            ) : null}
            <Button size="sm" variant={tab === "note" ? "default" : "outline"} onClick={() => setTab("note")}>
              Internal note
            </Button>
          </div>

          {!isWhatsApp ? (
            <p className="mb-2 text-xs text-muted-foreground">
              Replies on {conversation.channel} are sent via ManyChat flows (Automations). Use internal notes to coordinate with your team.
            </p>
          ) : !withinWindow && tab === "template" ? (
            <p className="mb-2 text-xs text-muted-foreground">
              It&apos;s been more than 24h since the customer&apos;s last message — send an approved template to re-open the conversation.
            </p>
          ) : null}

          {tab === "reply" && isWhatsApp && withinWindow ? (
            <div className="space-y-2">
              {cannedResponses.length > 0 ? (
                <Select
                  value=""
                  onChange={(e) => {
                    const canned = cannedResponses.find((c) => c.id === e.target.value);
                    if (canned) insertCannedResponse(canned);
                  }}
                  className="h-9 w-full"
                >
                  <option value="">Insert canned response…</option>
                  {cannedResponses.map((canned) => (
                    <option key={canned.id} value={canned.id}>
                      [{canned.language.toUpperCase()}] {canned.title}
                    </option>
                  ))}
                </Select>
              ) : null}
              <div className="flex gap-2">
                <Textarea
                  data-testid="inbox-reply-textarea"
                  value={composerText}
                  onChange={(e) => setComposerText(e.target.value)}
                  placeholder="Type a message…"
                  className="min-h-[44px] flex-1"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendReply();
                    }
                  }}
                />
                <Button
                  data-testid="inbox-send-reply-button"
                  aria-label="Send message"
                  onClick={handleSendReply}
                  disabled={sending || !composerText.trim()}
                >
                  <Send className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ) : null}

          {tab === "template" && isWhatsApp ? (
            <div className="space-y-2">
              <Select value={selectedTemplateId} onChange={(e) => setSelectedTemplateId(e.target.value)} className="h-9 w-full">
                <option value="">Choose a template…</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name} ({template.language})
                  </option>
                ))}
              </Select>
              {selectedTemplate ? (
                <div className="space-y-2 rounded-md border p-2">
                  <p className="text-sm text-muted-foreground">{selectedTemplate.body}</p>
                  {selectedTemplate.variables.map((variable, index) => (
                    <input
                      key={`${selectedTemplate.id}-${index}`}
                      value={templateValues[index] ?? ""}
                      onChange={(e) =>
                        setTemplateValues((prev) => prev.map((v, i) => (i === index ? e.target.value : v)))
                      }
                      placeholder={variable}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                    />
                  ))}
                  <Button size="sm" onClick={handleSendTemplate} disabled={sending}>
                    <Send className="mr-1 h-4 w-4" /> Send template
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === "note" ? (
            <div className="flex gap-2">
              <Textarea
                data-testid="inbox-note-textarea"
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Add an internal note (not visible to the customer)…"
                className="min-h-[44px] flex-1"
              />
              <Button
                data-testid="inbox-send-note-button"
                aria-label="Add internal note"
                onClick={handleSendNote}
                disabled={sending || !noteText.trim()}
                variant="secondary"
              >
                <StickyNote className="h-4 w-4" />
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
