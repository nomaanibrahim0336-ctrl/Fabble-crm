import { can } from "@fabble/shared";
import { Inbox } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { InboxClient } from "./inbox-client";
import type { ConversationListItem } from "./types";

export const metadata = { title: "Inbox" };
export const dynamic = "force-dynamic";

/**
 * Unified Inbox (spec 6.5): conversation list + thread view + customer
 * context panel. Initial data loads server-side; the client component
 * handles selection, filters, realtime updates and sending.
 */
export default async function InboxPage({
  searchParams = {},
}: {
  searchParams?: { conversation?: string };
}) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const supabase = createClient();

  const { data: conversations } = await supabase
    .from("conversations")
    .select(
      "id, channel, external_thread_id, status, assigned_to, last_message_at, last_message_preview, unread_count, last_inbound_at, customers(id, full_name, phone)",
    )
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(50);

  const { data: teammates } = await supabase
    .from("profiles")
    .select("id, full_name")
    .eq("is_active", true)
    .order("full_name", { ascending: true });

  const conversationList: ConversationListItem[] = (conversations ?? []).map((conversation) => ({
    ...conversation,
    customers: Array.isArray(conversation.customers) ? conversation.customers[0] ?? null : conversation.customers,
  })) as ConversationListItem[];
  const requestedConversation = conversationList.some((conversation) => conversation.id === searchParams.conversation)
    ? searchParams.conversation
    : undefined;
  const openCount = conversationList.filter((conversation) => ["open", "pending"].includes(conversation.status)).length;
  const unreadCount = conversationList.reduce((sum, conversation) => sum + conversation.unread_count, 0);
  const unassignedCount = conversationList.filter(
    (conversation) => ["open", "pending"].includes(conversation.status) && !conversation.assigned_to,
  ).length;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Inbox"
        description="Customer conversations, assignments and response workflow."
        icon={Inbox}
        accent="violet"
        actions={
          <div className="hidden items-center gap-2 xl:flex">
            <Badge variant="secondary">{openCount} open</Badge>
            <Badge className="bg-violet-500/10 text-violet-600 dark:text-violet-400">{unreadCount} unread</Badge>
            {unassignedCount > 0 ? <Badge variant="destructive">{unassignedCount} unassigned</Badge> : null}
          </div>
        }
      />
      <InboxClient
        initialConversations={conversationList}
        initialSelectedId={requestedConversation}
        teammates={teammates ?? []}
        currentUserId={auth.user.id}
        canSend={can(auth.profile.role, "inbox.send")}
      />
    </div>
  );
}
