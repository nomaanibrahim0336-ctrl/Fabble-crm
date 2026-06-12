import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

const STATUSES = ["open", "pending", "resolved", "snoozed"] as const;

/**
 * PATCH /api/conversations/:id — inbox triage actions (spec 6.5 / 8):
 * change `status` (open/pending/resolved/snoozed), reassign to a teammate
 * (`assigned_to`, null to unassign), or mark the thread read
 * (`unread_count: 0`).
 */
export async function PATCH(request: Request, { params }: RouteContext) {
  const check = await requireRole("inbox.send");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return apiError(400, "INVALID_BODY", "Request body must be JSON.");
  }

  const update: Record<string, unknown> = {};

  if ("status" in body) {
    if (!STATUSES.includes(body.status as (typeof STATUSES)[number])) {
      return apiError(400, "INVALID_BODY", `'status' must be one of: ${STATUSES.join(", ")}.`);
    }
    update.status = body.status;
  }

  if ("assigned_to" in body) {
    if (body.assigned_to !== null && typeof body.assigned_to !== "string") {
      return apiError(400, "INVALID_BODY", "'assigned_to' must be a profile id or null.");
    }
    update.assigned_to = body.assigned_to;
  }

  if ("unread_count" in body) {
    if (body.unread_count !== 0) {
      return apiError(400, "INVALID_BODY", "'unread_count' may only be set to 0 (mark as read).");
    }
    update.unread_count = 0;
  }

  if (Object.keys(update).length === 0) {
    return apiError(400, "INVALID_BODY", "No editable fields provided.");
  }

  const supabase = createClient();
  const { data: updated, error } = await supabase
    .from("conversations")
    .update(update)
    .eq("id", params.id)
    .select("id, channel, external_thread_id, status, assigned_to, last_message_at, last_message_preview, unread_count, last_inbound_at")
    .maybeSingle();
  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!updated) return apiError(404, "NOT_FOUND", "Conversation not found.");

  return NextResponse.json({ conversation: updated });
}
