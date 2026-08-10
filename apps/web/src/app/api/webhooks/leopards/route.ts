import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createLogger, QUEUE_NAMES, webhookIngestJobName, type WebhookIngestJob } from "@fabble/shared";

import { getConnectedLeopardsCredentials, verifyLeopardsPushSecret } from "@fabble/couriers";
import { enqueueWebhookIngestJob } from "@/lib/queue";
import { enqueueCourierSyncOnActivity } from "@/lib/sync-always-live";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const PROVIDER = "leopards";
const TOPIC = "status_push";
const RATE_LIMIT = { limit: 60, windowSeconds: 10 };

/** Header Leopards' Push API sends the shared secret in — configured as the "Push API Header" value on their portal. */
const PUSH_SECRET_HEADER = "x-leopards-secret";

const pushItemSchema = z.object({
  cn_number: z.union([z.string(), z.number()]),
  status: z.string(),
  receiver_name: z.string().nullish(),
  reason: z.string().nullish(),
  activity_date: z.string().nullish(),
});

const pushBodySchema = z.object({ data: z.array(pushItemSchema).min(1) });

/** Leopards' documented Push API response shape: an array with one result object. */
function pushResponse(status: 0 | 1, errors: string[], httpStatus: number) {
  return NextResponse.json([{ status, errors }], { status: httpStatus });
}

/**
 * POST /api/webhooks/leopards — Leopards Courier Push API receiver. Leopards
 * posts shipment status updates here in real time instead of us polling
 * `getBookedPacketLastStatus` (see `/api/shipments/sync`). Configure this
 * route's URL and the shared secret (set as the Leopards integration's
 * "Push API webhook secret" in Settings → Integrations) as the "Push API
 * URL" / "Push API Header" (`X-Leopards-Secret: <secret>`) on Leopards'
 * E-Com Portal → Push API Management page.
 *
 * Flow (same store-then-queue pattern as the Shopify/WhatsApp receivers):
 * verify shared secret → store raw in `webhook_events` → enqueue a
 * `webhook-ingest` job → ack immediately. Domain processing (shipment/order
 * status transitions, inventory release on return) happens in the worker
 * (`apps/worker/src/handlers/leopards`), so a burst of pushes — or Leopards
 * retrying a slow delivery — never blocks this route or duplicates writes;
 * the previous version ran all of that inline here.
 *
 * No session auth — Leopards has no user session — secured instead by the
 * shared secret header, verified timing-safe.
 *
 * Idempotency: external_id = SHA-256 of the raw body — Leopards' push
 * deliveries carry no delivery id, and a retry resends the same body
 * byte-for-byte. The insert is ON CONFLICT (provider, external_id) DO
 * NOTHING (the job itself is also deduped via jobId = webhook_events.id).
 */
export async function POST(request: Request) {
  const rateLimit = await checkRateLimit("webhooks:leopards", getClientIp(request), RATE_LIMIT.limit, RATE_LIMIT.windowSeconds);
  if (!rateLimit.allowed) {
    return pushResponse(0, ["Too many requests."], 429);
  }

  const supabase = createAdminClient();

  const credentials = await getConnectedLeopardsCredentials(supabase);
  const secretHeader = request.headers.get(PUSH_SECRET_HEADER);
  const signatureValid = credentials !== null && verifyLeopardsPushSecret(secretHeader, credentials.webhook_secret);

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch (error) {
    log("error", "failed to read request body", { error: errMsg(error) });
    return pushResponse(0, ["Unreadable request body."], 400);
  }

  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const payload = parseJsonObject(rawBody);

  if (!signatureValid) {
    // Record the rejection for forensics under a non-colliding external_id,
    // matching the Shopify/WhatsApp receivers — an attacker must never be
    // able to occupy a genuine delivery's external_id and turn it into a
    // no-op.
    log("warn", "invalid webhook signature — rejecting", { secretPresent: secretHeader !== null });
    const { error } = await supabase.from("webhook_events").upsert(
      {
        provider: PROVIDER,
        topic: TOPIC,
        external_id: `invalid-signature:${bodyHash}`,
        payload: payload ?? { raw: rawBody.slice(0, 10_000) },
        signature_valid: false,
        status: "skipped",
        error: "Missing or invalid X-Leopards-Secret header.",
      },
      { onConflict: "provider,external_id", ignoreDuplicates: true },
    );
    if (error) {
      log("error", "failed to record invalid-signature event", { error: error.message });
    }
    return pushResponse(0, ["Missing or invalid X-Leopards-Secret header."], 401);
  }

  const parsed = pushBodySchema.safeParse(payload);
  if (!parsed.success) {
    return pushResponse(0, parsed.error.issues.map((issue) => issue.message), 400);
  }

  // (1) Store raw event — idempotent via UNIQUE (provider, external_id).
  const externalId = bodyHash;
  let eventId: string | null = null;
  try {
    const { data, error } = await supabase
      .from("webhook_events")
      .upsert(
        {
          provider: PROVIDER,
          topic: TOPIC,
          external_id: externalId,
          payload,
          signature_valid: true,
          status: "received",
        },
        { onConflict: "provider,external_id", ignoreDuplicates: true },
      )
      .select("id")
      .maybeSingle<{ id: string }>();
    if (error) throw new Error(error.message);

    if (!data) {
      // Duplicate delivery. Normally a pure no-op, but if the first
      // delivery stored the row and then crashed before enqueueing, this
      // retry self-heals by re-enqueueing (jobId dedupes in BullMQ).
      const { data: existing } = await supabase
        .from("webhook_events")
        .select("id, status")
        .eq("provider", PROVIDER)
        .eq("external_id", externalId)
        .maybeSingle<{ id: string; status: string }>();
      if (existing && existing.status === "received") {
        await enqueue(existing.id).catch((error) =>
          log("error", "re-enqueue of duplicate failed", { eventId: existing.id, error: errMsg(error) }),
        );
      }
      log("info", "duplicate delivery — no-op", { externalId });
      return pushResponse(1, [], 202);
    }
    eventId = data.id;
  } catch (error) {
    log("error", "failed to store webhook event", { error: errMsg(error) });
    // Nothing stored → 500 so Leopards' Push API retries.
    return pushResponse(0, ["Failed to store event."], 500);
  }

  // (2) Enqueue for the worker, then ack fast.
  try {
    await enqueue(eventId);
  } catch (error) {
    // Raw event IS stored, so even on 500 + a Leopards retry the conflict
    // branch above re-enqueues rather than double-inserting.
    log("error", "failed to enqueue webhook-ingest job", { eventId, queue: QUEUE_NAMES.WEBHOOK_INGEST, error: errMsg(error) });
    return pushResponse(0, ["Stored but failed to enqueue."], 500);
  }

  void enqueueCourierSyncOnActivity();

  return pushResponse(1, [], 202);
}

/** Adds the ingest job; jobId = webhook_events.id makes the add idempotent. */
async function enqueue(webhookEventId: string): Promise<void> {
  const job: WebhookIngestJob = { webhookEventId, provider: PROVIDER, topic: TOPIC };
  await enqueueWebhookIngestJob(webhookIngestJobName(PROVIDER, TOPIC), job);
}

/** Parses the body as JSON, returning null when it is not a JSON value. */
function parseJsonObject(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Structured, phone-free logging. */
const log = createLogger("api.webhooks.leopards");
