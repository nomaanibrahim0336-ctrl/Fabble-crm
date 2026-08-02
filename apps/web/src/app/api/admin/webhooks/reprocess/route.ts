import { NextResponse } from "next/server";
import { z } from "zod";
import { webhookIngestJobName } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { enqueueWebhookIngestJob, getWebhookIngestQueue } from "@/lib/queue";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  /** Reprocess stranded `received` rows and/or dead-letter `failed` rows. */
  scope: z.enum(["stranded", "failed", "both"]).default("both"),
  limit: z.number().int().min(1).max(200).optional().default(50),
  /** Optional single-row retry. */
  id: z.string().uuid().optional(),
});

/**
 * POST /api/admin/webhooks/reprocess — reset + re-enqueue webhook_events for ingest.
 */
export async function POST(request: Request) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json ?? {});
  if (!parsed.success) {
    return apiError(400, "INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid body.");
  }

  const { scope, limit, id } = parsed.data;
  const statuses =
    id != null
      ? (["received", "failed", "processing"] as const)
      : scope === "stranded"
        ? (["received"] as const)
        : scope === "failed"
          ? (["failed"] as const)
          : (["received", "failed"] as const);

  const supabase = createAdminClient();
  let query = supabase
    .from("webhook_events")
    .select("id, provider, topic, status")
    .in("status", [...statuses])
    .order("created_at", { ascending: true })
    .limit(limit);

  if (id) {
    query = supabase
      .from("webhook_events")
      .select("id, provider, topic, status")
      .eq("id", id)
      .limit(1);
  }

  const { data: rows, error } = await query.returns<
    { id: string; provider: string; topic: string | null; status: string }[]
  >();
  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!rows?.length) {
    return NextResponse.json({ ok: true, requeued: 0, message: "Nothing to reprocess." });
  }

  const queue = getWebhookIngestQueue();
  let requeued = 0;
  const errors: string[] = [];

  for (const row of rows) {
    const { error: updErr } = await supabase
      .from("webhook_events")
      .update({ status: "received", error: null })
      .eq("id", row.id);
    if (updErr) {
      errors.push(`${row.id}: ${updErr.message}`);
      continue;
    }

    // Drop any completed/failed BullMQ job with the same id so re-add succeeds.
    try {
      const existing = await queue.getJob(row.id);
      if (existing) await existing.remove();
    } catch {
      // ignore — add may still succeed
    }

    try {
      await enqueueWebhookIngestJob(
        webhookIngestJobName(row.provider, row.topic ?? ""),
        { webhookEventId: row.id, provider: row.provider, topic: row.topic ?? "" },
        row.id,
      );
      requeued += 1;
    } catch (err) {
      errors.push(`${row.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return NextResponse.json({
    ok: errors.length === 0,
    requeued,
    considered: rows.length,
    errors: errors.slice(0, 10),
    message: `Requeued ${requeued} of ${rows.length} webhook event(s).`,
  });
}
