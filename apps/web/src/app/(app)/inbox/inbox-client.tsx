"use client";

import * as React from "react";

import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

import { ConversationList } from "./conversation-list";
import { CustomerPanel } from "./customer-panel";
import { ThreadView } from "./thread-view";
import type { ConversationListItem, Teammate } from "./types";

interface InboxClientProps {
  initialConversations: ConversationListItem[];
  initialSelectedId?: string;
  teammates: Teammate[];
  currentUserId: string;
  canSend: boolean;
}

export function InboxClient({ initialConversations, initialSelectedId, teammates, canSend }: InboxClientProps) {
  const [conversations, setConversations] = React.useState(initialConversations);
  const [selectedId, setSelectedId] = React.useState<string | null>(
    initialSelectedId ?? initialConversations[0]?.id ?? null,
  );
  const [statusFilter, setStatusFilter] = React.useState("");
  const [channelFilter, setChannelFilter] = React.useState("");
  const [assigneeFilter, setAssigneeFilter] = React.useState("");
  const [unreadOnly, setUnreadOnly] = React.useState(false);

  // Realtime: keep the conversation list in sync with new/updated threads.
  React.useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel("inbox-conversations")
      .on("postgres_changes", { event: "*", schema: "public", table: "conversations" }, (payload) => {
        const row = payload.new as Partial<ConversationListItem> & { id?: string };
        const id = row.id;
        if (!id) return;
        setConversations((prev) => {
          const existing = prev.find((c) => c.id === id);
          const merged: ConversationListItem = existing
            ? { ...existing, ...row, id }
            : {
                id,
                channel: row.channel ?? "whatsapp",
                external_thread_id: row.external_thread_id ?? "",
                status: row.status ?? "open",
                assigned_to: row.assigned_to ?? null,
                last_message_at: row.last_message_at ?? null,
                last_message_preview: row.last_message_preview ?? null,
                unread_count: row.unread_count ?? 0,
                last_inbound_at: row.last_inbound_at ?? null,
                customers: null,
              };
          const rest = prev.filter((c) => c.id !== id);
          return [merged, ...rest].sort((a, b) => {
            const at = a.last_message_at ? new Date(a.last_message_at).getTime() : 0;
            const bt = b.last_message_at ? new Date(b.last_message_at).getTime() : 0;
            return bt - at;
          });
        });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const filtered = conversations.filter((conversation) => {
    if (statusFilter && conversation.status !== statusFilter) return false;
    if (channelFilter && conversation.channel !== channelFilter) return false;
    if (assigneeFilter === "unassigned" && conversation.assigned_to) return false;
    if (assigneeFilter && assigneeFilter !== "unassigned" && conversation.assigned_to !== assigneeFilter) return false;
    if (unreadOnly && conversation.unread_count === 0) return false;
    return true;
  });

  React.useEffect(() => {
    if (selectedId && !filtered.some((c) => c.id === selectedId)) {
      setSelectedId(filtered[0]?.id ?? null);
    }
  }, [filtered, selectedId]);

  function handleConversationPatch(id: string, patch: Partial<ConversationListItem>) {
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  const selected = conversations.find((c) => c.id === selectedId) ?? null;

  return (
    <div className="flex h-[calc(100vh-10.5rem)] min-h-[520px] gap-4">
      <div
        className={cn(
          "w-full shrink-0 overflow-hidden rounded-xl border bg-card/80 shadow-sm backdrop-blur lg:w-80",
          selectedId ? "hidden lg:block" : "block",
        )}
      >
        <ConversationList
          conversations={filtered}
          selectedId={selectedId}
          onSelect={setSelectedId}
          teammates={teammates}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          channelFilter={channelFilter}
          onChannelFilterChange={setChannelFilter}
          assigneeFilter={assigneeFilter}
          onAssigneeFilterChange={setAssigneeFilter}
          unreadOnly={unreadOnly}
          onUnreadOnlyChange={setUnreadOnly}
        />
      </div>
      <div
        className={cn(
          "min-w-0 flex-1 overflow-hidden rounded-xl border bg-card/80 shadow-sm backdrop-blur",
          selectedId ? "block" : "hidden lg:block",
        )}
      >
        {selected ? (
          <ThreadView
            key={selected.id}
            conversation={selected}
            canSend={canSend}
            teammates={teammates}
            onConversationPatch={(patch) => handleConversationPatch(selected.id, patch)}
            onDetailChange={() => {}}
            onBack={() => setSelectedId(null)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            No conversations yet.
          </div>
        )}
      </div>
      <div className="hidden w-80 shrink-0 overflow-y-auto rounded-xl border bg-card/80 shadow-sm backdrop-blur lg:block">
        {selected ? <CustomerPanel key={selected.id} conversationId={selected.id} canSend={canSend} /> : null}
      </div>
    </div>
  );
}
