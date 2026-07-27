"use client";

import { Bot, Facebook, Instagram, MessageCircle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

import {
  CONVERSATION_CHANNELS,
  CONVERSATION_CHANNEL_LABELS,
  CONVERSATION_STATUSES,
  CONVERSATION_STATUS_LABELS,
  type ConversationChannel,
  type ConversationListItem,
  type Teammate,
} from "./types";

const CHANNEL_ICONS: Record<ConversationChannel, React.ComponentType<{ className?: string }>> = {
  whatsapp: MessageCircle,
  instagram: Instagram,
  facebook: Facebook,
  manychat: Bot,
};

const CHANNEL_ICON_CLASSES: Record<ConversationChannel, string> = {
  whatsapp: "text-green-600",
  instagram: "text-pink-600",
  facebook: "text-blue-600",
  manychat: "text-purple-600",
};

function relativeTime(value: string | null): string {
  if (!value) return "";
  const diffMs = Date.now() - new Date(value).getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

interface ConversationListProps {
  conversations: ConversationListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  teammates: Teammate[];
  statusFilter: string;
  onStatusFilterChange: (value: string) => void;
  channelFilter: string;
  onChannelFilterChange: (value: string) => void;
  assigneeFilter: string;
  onAssigneeFilterChange: (value: string) => void;
  unreadOnly: boolean;
  onUnreadOnlyChange: (value: boolean) => void;
}

export function ConversationList({
  conversations,
  selectedId,
  onSelect,
  teammates,
  statusFilter,
  onStatusFilterChange,
  channelFilter,
  onChannelFilterChange,
  assigneeFilter,
  onAssigneeFilterChange,
  unreadOnly,
  onUnreadOnlyChange,
}: ConversationListProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b p-3">
        <div className="grid grid-cols-2 gap-2">
          <Select aria-label="Filter by channel" value={channelFilter} onChange={(e) => onChannelFilterChange(e.target.value)}>
            <option value="">All channels</option>
            {CONVERSATION_CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                {CONVERSATION_CHANNEL_LABELS[channel]}
              </option>
            ))}
          </Select>
          <Select aria-label="Filter by status" value={statusFilter} onChange={(e) => onStatusFilterChange(e.target.value)}>
            <option value="">All statuses</option>
            {CONVERSATION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {CONVERSATION_STATUS_LABELS[status]}
              </option>
            ))}
          </Select>
        </div>
        <Select aria-label="Filter by assignee" value={assigneeFilter} onChange={(e) => onAssigneeFilterChange(e.target.value)}>
          <option value="">Everyone</option>
          <option value="unassigned">Unassigned</option>
          {teammates.map((teammate) => (
            <option key={teammate.id} value={teammate.id}>
              {teammate.full_name ?? "Unnamed"}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => onUnreadOnlyChange(e.target.checked)}
            className="h-4 w-4 rounded border-input"
          />
          Unread only
        </label>
      </div>

      <div className="flex-1 overflow-y-auto">
        {conversations.length === 0 ? (
          <EmptyState
            title="No conversations found"
            description="Try clearing a filter or wait for a new customer message."
            className="px-4"
          />
        ) : (
          conversations.map((conversation) => {
            const Icon = CHANNEL_ICONS[conversation.channel];
            const name = conversation.customers?.full_name || conversation.customers?.phone || "Unknown";
            return (
              <button
                key={conversation.id}
                type="button"
                onClick={() => onSelect(conversation.id)}
                className={cn(
                  "flex w-full flex-col gap-1 border-b p-3 text-left transition-colors hover:bg-accent",
                  selectedId === conversation.id && "bg-accent",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 truncate">
                    <Icon className={cn("h-4 w-4 shrink-0", CHANNEL_ICON_CLASSES[conversation.channel])} />
                    <span className={cn("truncate text-sm", conversation.unread_count > 0 ? "font-semibold" : "font-medium")}>
                      {name}
                    </span>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(conversation.last_message_at)}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-xs text-muted-foreground">{conversation.last_message_preview || "—"}</p>
                  <div className="flex shrink-0 items-center gap-1">
                    {conversation.unread_count > 0 ? (
                      <Badge className="h-5 min-w-5 justify-center px-1.5">{conversation.unread_count}</Badge>
                    ) : null}
                    <Badge variant="outline" className="text-[10px]">
                      {CONVERSATION_STATUS_LABELS[conversation.status]}
                    </Badge>
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
