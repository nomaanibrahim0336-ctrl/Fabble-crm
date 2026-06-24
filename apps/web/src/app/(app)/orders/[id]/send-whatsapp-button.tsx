"use client";

import * as React from "react";
import { MessageCircle, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

interface WaTemplate {
  id: string;
  name: string;
  language: string;
  body: string;
  variables: string[];
}

interface ContextResponse {
  phone: string | null;
  conversation_id: string | null;
  within_whatsapp_window: boolean;
}

async function postJson<T>(url: string, body: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
    if (!response.ok) {
      return { ok: false, error: payload?.error?.message ?? `Request failed (${response.status}).` };
    }
    return { ok: true, data: payload as T };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

/** Quick-send button + dialog: messages the customer on WhatsApp directly from their order page. */
export function SendWhatsAppButton({ customerId, phone }: { customerId: string; phone: string | null }) {
  const [open, setOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState(false);
  const [withinWindow, setWithinWindow] = React.useState(false);
  const [tab, setTab] = React.useState<"reply" | "template">("template");
  const [text, setText] = React.useState("");
  const [templates, setTemplates] = React.useState<WaTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = React.useState("");
  const [templateValues, setTemplateValues] = React.useState<string[]>([]);

  const selectedTemplate = templates.find((t) => t.id === selectedTemplateId) ?? null;

  React.useEffect(() => {
    setTemplateValues(selectedTemplate ? selectedTemplate.variables.map(() => "") : []);
  }, [selectedTemplate]);

  function openDialog() {
    setOpen(true);
    setError(null);
    setSent(false);
    setText("");
    setSelectedTemplateId("");
    setLoading(true);

    Promise.all([
      fetch(`/api/customers/${customerId}/whatsapp`).then((res) => res.json() as Promise<ContextResponse>),
      fetch("/api/wa-templates?status=APPROVED").then((res) => res.json() as Promise<{ templates: WaTemplate[] }>),
    ])
      .then(([context, templateData]) => {
        setWithinWindow(context.within_whatsapp_window);
        setTab(context.within_whatsapp_window ? "reply" : "template");
        setTemplates(templateData.templates ?? []);
      })
      .catch(() => setError("Failed to load WhatsApp context."))
      .finally(() => setLoading(false));
  }

  async function handleSendReply() {
    const body = text.trim();
    if (!body) return;
    setSending(true);
    setError(null);
    const result = await postJson(`/api/customers/${customerId}/whatsapp`, { body });
    setSending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSent(true);
    setText("");
  }

  async function handleSendTemplate() {
    if (!selectedTemplate) return;
    const components =
      selectedTemplate.variables.length > 0
        ? [{ type: "body", parameters: templateValues.map((value) => ({ type: "text", text: value })) }]
        : [];
    setSending(true);
    setError(null);
    const result = await postJson(`/api/customers/${customerId}/whatsapp`, {
      template: { name: selectedTemplate.name, language: selectedTemplate.language, components },
    });
    setSending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSent(true);
    setSelectedTemplateId("");
  }

  if (!phone) return null;

  return (
    <>
      <Button size="sm" variant="outline" onClick={openDialog}>
        <MessageCircle className="mr-1.5 h-4 w-4" /> Message on WhatsApp
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send WhatsApp message</DialogTitle>
            <DialogDescription>To {phone}</DialogDescription>
          </DialogHeader>

          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : sent ? (
            <p className="text-sm text-emerald-600">Message sent.</p>
          ) : (
            <div className="space-y-3">
              {error ? <p className="text-sm text-destructive">{error}</p> : null}

              <div className="flex gap-1">
                {withinWindow ? (
                  <Button size="sm" variant={tab === "reply" ? "default" : "outline"} onClick={() => setTab("reply")}>
                    Message
                  </Button>
                ) : null}
                <Button size="sm" variant={tab === "template" ? "default" : "outline"} onClick={() => setTab("template")}>
                  Template
                </Button>
              </div>

              {!withinWindow && tab === "template" ? (
                <p className="text-xs text-muted-foreground">
                  No open 24h window with this customer yet — send an approved template to start the conversation.
                </p>
              ) : null}

              {tab === "reply" && withinWindow ? (
                <Textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Type a message…"
                  className="min-h-[88px]"
                />
              ) : null}

              {tab === "template" ? (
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
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}

          {!loading && !sent ? (
            <DialogFooter>
              {tab === "reply" ? (
                <Button onClick={handleSendReply} disabled={sending || !text.trim()}>
                  <Send className="mr-1.5 h-4 w-4" /> Send
                </Button>
              ) : (
                <Button onClick={handleSendTemplate} disabled={sending || !selectedTemplate}>
                  <Send className="mr-1.5 h-4 w-4" /> Send template
                </Button>
              )}
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
