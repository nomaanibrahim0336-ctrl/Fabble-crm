import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  QUEUE_NAMES,
  WEBHOOK_INGEST_JOB_OPTIONS,
  webhookIngestJobName,
  type WebhookIngestJob,
} from "@fabble/shared";

import { getWebhookIngestQueue } from "@/lib/queue";
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/server";

const RATE_LIMIT = { limit: 120, windowSeconds: 10 };

/**
 * POST /api/webhooks/shopify — public webhook receiver (spec 5.1, 9.2, 9.3).
 *
 * The middleware exempts /api/webhooks/* from auth; authenticity comes from
 * the `X-Shopify-Hmac-Sha256` header instead: base64(HMAC-SHA256(raw body))
 * keyed with SHOPIFY_API_SECRET, compared timing-safely. The body is read
 * RAW before any JSON parsing — parsing first would break the HMAC.
 *
 * Flow (spec 3): verify → store raw in `webhook_events` → enqueue a
 * `webhook-ingest` job → 200 immediately. All domain processing happens in
 * the worker so webhook bursts never block this route (spec 2).
 *
 * Idempotency (spec 9.3): external_id = `X-Shopify-Webhook-Id` (unique per
 * delivery attempt-group), falling back to shop+topic+body-hash. The insert
 * is ON CONFLICT (provider, external_id) DO NOTHING — a duplicate delivery
 * returns 200 without re-processing (the job itself is also deduped via
 * jobId = webhook_events.id, and the processor no-ops on processed rows).
 *
 * Responses: 200 stored/duplicate · 401 bad signature (logged + recorded
 * with signature_valid=false, status=skipped) · 500 unexpected (Shopify
 * retries up to 19 times — safe because of the idempotency guard).
 *
 * Never log payload contents here — order/customer payloads contain phone
 * numbers (spec 9.5).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDER = "shopify";

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const rateLimit = await checkRateLimit("webhooks:shopify", ip, RATE_LIMIT.limit, RATE_LIMIT.windowSeconds);
  if (!rateLimit.allowed) {
    log("warn", "rate limit exceeded", { ip });
    return rateLimitResponse(rateLimit.retryAfterSeconds!);
  }

  const topic = request.headers.get("x-shopify-topic") ?? "unknown";
  const shopDomain = request.headers.get("x-shopify-shop-domain") ?? "unknown";
  const webhookId = request.headers.get("x-shopify-webhook-id");
  const hmacHeader = request.headers.get("x-shopify-hmac-sha256");

  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    log("error", "SHOPIFY_API_SECRET is not configured", { topic, shopDomain });
    return NextResponse.json(
      { error: { code: "config", message: "Webhook receiver not configured." } },
      { status: 500 },
    );
  }

  // (1) RAW body first — required for HMAC verification.
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch (error) {
    log("error", "failed to read request body", { topic, shopDomain, error: errMsg(error) });
    return NextResponse.json(
      { error: { code: "body", message: "Unreadable body." } },
      { status: 500 },
    );
  }

  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const payload = parseJsonObject(rawBody);

  // (2) Verify signature (timing-safe).
  const signatureValid = verifyShopifyHmac(rawBody, hmacHeader, secret);

  const supabase = createAdminClient();

  if (!signatureValid) {
    // Record the rejection for forensics under a non-colliding external_id —
    // an attacker must never be able to occupy a genuine webhook id and turn
    // the real delivery into a no-op.
    log("warn", "invalid webhook signature — rejecting", {
      topic,
      shopDomain,
      webhookId: webhookId ?? "(missing)",
      hmacPresent: hmacHeader !== null,
    });
    const { error } = await supabase.from("webhook_events").upsert(
      {
        provider: PROVIDER,
        topic,
        external_id: `invalid-signature:${bodyHash}`,
        payload: payload ?? { raw: rawBody.slice(0, 10_000) },
        signature_valid: false,
        status: "skipped",
        error: "Invalid X-Shopify-Hmac-Sha256 signature",
      },
      { onConflict: "provider,external_id", ignoreDuplicates: true },
    );
    if (error) {
      log("error", "failed to record invalid-signature event", { topic, error: error.message });
    }
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Invalid webhook signature." } },
      { status: 401 },
    );
  }

  // (3) Store raw event — idempotent via UNIQUE (provider, external_id).
  const externalId = webhookId ?? `${shopDomain}:${topic}:${bodyHash}`;
  let eventId: string | null = null;
  try {
    const { data, error } = await supabase
      .from("webhook_events")
      .upsert(
        {
          provider: PROVIDER,
          topic,
          external_id: externalId,
          payload: payload ?? { raw: rawBody.slice(0, 10_000) },
          signature_valid: true,
          status: "received",
        },
        { onConflict: "provider,external_id", ignoreDuplicates: true },
      )
      .select("id")
      .maybeSingle<{ id: string }>();
    if (error) throw new Error(error.message);

    if (!data) {
      // Duplicate delivery. Normally a pure no-op (200), but if the first
      // delivery stored the row and then crashed before enqueueing, this
      // retry self-heals by re-enqueueing (jobId dedupes in BullMQ).
      const { data: existing } = await supabase
        .from("webhook_events")
        .select("id, status")
        .eq("provider", PROVIDER)
        .eq("external_id", externalId)
        .maybeSingle<{ id: string; status: string }>();
      if (existing && existing.status === "received") {
        await enqueue(existing.id, topic).catch((error) =>
          log("error", "re-enqueue of duplicate failed", {
            topic,
            eventId: existing.id,
            error: errMsg(error),
          }),
        );
      }
      log("info", "duplicate delivery — no-op", { topic, shopDomain, externalId });
      return NextResponse.json({ ok: true, duplicate: true });
    }
    eventId = data.id;
  } catch (error) {
    log("error", "failed to store webhook event", { topic, shopDomain, error: errMsg(error) });
    // Nothing stored → 500 so Shopify retries.
    return NextResponse.json(
      { error: { code: "storage", message: "Failed to store event." } },
      { status: 500 },
    );
  }

  // (4) Enqueue for the worker, then return fast.
  try {
    await enqueue(eventId, topic);
  } catch (error) {
    // Raw event IS stored, so even on 500 + Shopify retry the conflict
    // branch above re-enqueues rather than double-inserting.
    log("error", "failed to enqueue webhook-ingest job", {
      topic,
      eventId,
      queue: QUEUE_NAMES.WEBHOOK_INGEST,
      error: errMsg(error),
    });
    return NextResponse.json(
      { error: { code: "queue", message: "Stored but failed to enqueue." } },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true });
}

/** Adds the ingest job; jobId = webhook_events.id makes the add idempotent. */
async function enqueue(webhookEventId: string, topic: string): Promise<void> {
  const job: WebhookIngestJob = { webhookEventId, provider: PROVIDER, topic };
  await getWebhookIngestQueue().add(webhookIngestJobName(PROVIDER, topic), job, {
    ...WEBHOOK_INGEST_JOB_OPTIONS,
    jobId: webhookEventId,
  });
}

/** base64(HMAC-SHA256(raw body, SHOPIFY_API_SECRET)), timing-safe compare. */
function verifyShopifyHmac(
  rawBody: string,
  hmacHeader: string | null,
  secret: string,
): boolean {
  if (!hmacHeader) return false;
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(hmacHeader, "base64");
  } catch {
    return false;
  }
  return provided.length === digest.length && timingSafeEqual(provided, digest);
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
function log(
  level: "info" | "warn" | "error",
  message: string,
  fields: Record<string, unknown> = {},
): void {
  const line = JSON.stringify({ at: "webhooks.shopify", level, message, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
