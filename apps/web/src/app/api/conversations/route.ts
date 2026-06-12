import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

const STATUSES = ["open", "pending", "resolved", "snoozed"] as const;
const CHANNELS = ["whatsapp", "instagram", "facebook", "manychat"] as const;

/**
 * GET /api/conversations — unified inbox thread list (spec 6.5 / 8).
 *
 * Query params: `status`, `channel`, `unread` ("true" = unread_count > 0),
 * `page` (1-based), `pageSize`. Ordered by most recently active thread.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const channel = url.searchParams.get("channel");
  const unreadOnly = url.searchParams.get("unread") === "true";
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(url.searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE)) || DEFAULT_PAGE_SIZE),
  );

  if (status && !STATUSES.includes(status as (typeof STATUSES)[number])) {
    return apiError(400, "INVALID_STATUS", `Unknown conversation status: ${status}`);
  }
  if (channel && !CHANNELS.includes(channel as (typeof CHANNELS)[number])) {
    return apiError(400, "INVALID_CHANNEL", `Unknown conversation channel: ${channel}`);
  }

  const supabase = createClient();
  let query = supabase
    .from("conversations")
    .select(
      "id, channel, external_thread_id, status, assigned_to, last_message_at, last_message_preview, unread_count, last_inbound_at, customers(id, full_name, phone)",
      { count: "exact" },
    )
    .order("last_message_at", { ascending: false, nullsFirst: false });

  if (status) query = query.eq("status", status);
  if (channel) query = query.eq("channel", channel);
  if (unreadOnly) query = query.gt("unread_count", 0);

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  query = query.range(from, to);

  const { data, error, count } = await query;
  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  return NextResponse.json({
    conversations: data ?? [],
    total: count ?? 0,
    page,
    pageSize,
  });
}
