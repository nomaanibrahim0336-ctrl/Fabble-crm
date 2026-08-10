import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  createLogger,
  QUEUE_NAMES,
  webhookIngestJobName,
  type WebhookIngestJob,
} from "@fabble/shared";

import { enqueueWebhookIngestJob } from "@/lib/queue";
import { enqueueInboxSyncOnActivity } from "@/lib/inbox-always-live";
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/server";

/** Meta can legitimately burst on retries/backfill; generous but bounded. */
const RATE_LIMIT = { limit: 120, windowSeconds: 10 };

/**
 * GET /api/webhooks/whatsapp — Meta's webhook verification handshake
 * (spec 5.3): echoes `hub.challenge` when `hub.verify_token` matches
 * `WHATSAPP_VERIFY_TOKEN` and `hub.mode === "subscribe"`.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDER = "whatsapp";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");

  const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN;
  if (!expectedToken) {
    log("error", "WHATSAPP_VERIFY_TOKEN is not configured", {});
    return new NextResponse("Webhook receiver not configured.", { status: 500 });
  }

  // Constant-time compare, matching how every other secret in this codebase
  // is checked (avoids a timing side-channel on the verify token).
  const tokenMatches =
    token != null &&
    Buffer.byteLength(token) === Buffer.byteLength(expectedToken) &&
    timingSafeEqual(Buffer.from(token), Buffer.from(expectedToken));
  if (mode === "subscribe" && tokenMatches && challenge) {
    return new NextResponse(challenge, { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

/**
 * POST /api/webhooks/whatsapp — public webhook receiver (spec 5.3, 9.2, 9.3).
 *
 * The middleware exempts /api/webhooks/* from auth; authenticity comes from
 * the `X-Hub-Signature-256` header instead: `sha256=` + HMAC-SHA256(raw body)
 * keyed with META_APP_SECRET, compared timing-safely. The body is read RAW
 * before any JSON parsing.
 *
 * Flow (spec 3): verify → store raw in `webhook_events` → enqueue a
 * `webhook-ingest` job → 200 immediately. Domain processing (conversation +
 * message upserts, status receipts, template status) happens in the worker.
 *
 * Idempotency (spec 9.3): external_id is the SHA-256 of the raw body — Meta
 * retries deliver byte-identical payloads. The insert is
 * ON CONFLICT (provider, external_id) DO NOTHING.
 *
 * Never log message bodies or phone numbers here (spec 9.5).
 */
export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const rateLimit = await checkRateLimit("webhooks:whatsapp", ip, RATE_LIMIT.limit, RATE_LIMIT.windowSeconds);
  if (!rateLimit.allowed) {
    log("warn", "rate limit exceeded", { ip });
    return rateLimitResponse(rateLimit.retryAfterSeconds!);
  }

  const signatureHeader = request.headers.get("x-hub-signature-256");

  const secret = process.env.META_APP_SECRET;
  if (!secret) {
    log("error", "META_APP_SECRET is not configured", {});
    return NextResponse.json(
      { error: { code: "config", message: "Webhook receiver not configured." } },
      { status: 500 },
    );
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch (error) {
    log("error", "failed to read request body", { error: errMsg(error) });
    return NextResponse.json({ error: { code: "body", message: "Unreadable body." } }, { status: 500 });
  }

  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const payload = parseJsonObject(rawBody);

  const signatureValid = verifyMetaSignature(rawBody, signatureHeader, secret);

  const supabase = createAdminClient();

  if (!signatureValid) {
    log("warn", "invalid webhook signature — rejecting", { signaturePresent: signatureHeader !== null });
    const { error } = await supabase.from("webhook_events").upsert(
      {
        provider: PROVIDER,
        topic: "unknown",
        external_id: `invalid-signature:${bodyHash}`,
        payload: payload ?? { raw: rawBody.slice(0, 10_000) },
        signature_valid: false,
        status: "skipped",
        error: "Invalid X-Hub-Signature-256 signature",
      },
      { onConflict: "provider,external_id", ignoreDuplicates: true },
    );
    if (error) {
      log("error", "failed to record invalid-signature event", { error: error.message });
    }
    return NextResponse.json({ error: { code: "unauthorized", message: "Invalid webhook signature." } }, { status: 401 });
  }

  if (payload?.object !== "whatsapp_business_account") {
    // Not a WhatsApp event (other Graph API products can share this app) — ack and ignore.
    return NextResponse.json({ ok: true, ignored: true });
  }

  const topic = firstChangeField(payload) ?? "unknown";
  const externalId = bodyHash;

  let eventId: string | null = null;
  try {
    const { data, error } = await supabase
      .from("webhook_events")
      .upsert(
        {
          provider: PROVIDER,
          topic,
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
      const { data: existing } = await supabase
        .from("webhook_events")
        .select("id, status")
        .eq("provider", PROVIDER)
        .eq("external_id", externalId)
        .maybeSingle<{ id: string; status: string }>();
      if (existing && existing.status === "received") {
        await enqueue(existing.id, topic).catch((error) =>
          log("error", "re-enqueue of duplicate failed", { eventId: existing.id, error: errMsg(error) }),
        );
        if (topic === "messages") {
          void enqueueInboxSyncOnActivity();
        }
      }
      return NextResponse.json({ ok: true, duplicate: true });
    }
    eventId = data.id;
  } catch (error) {
    log("error", "failed to store webhook event", { error: errMsg(error) });
    return NextResponse.json({ error: { code: "storage", message: "Failed to store event." } }, { status: 500 });
  }

  try {
    await enqueue(eventId, topic);
  } catch (error) {
    log("error", "failed to enqueue webhook-ingest job", {
      eventId,
      queue: QUEUE_NAMES.WEBHOOK_INGEST,
      error: errMsg(error),
    });
    return NextResponse.json({ error: { code: "queue", message: "Stored but failed to enqueue." } }, { status: 500 });
  }

  // Always-live inbox: pulse catch-up when a message arrives (not status receipts).
  if (topic === "messages") {
    void enqueueInboxSyncOnActivity();
  }

  return NextResponse.json({ ok: true });
}

async function enqueue(webhookEventId: string, topic: string): Promise<void> {
  const job: WebhookIngestJob = { webhookEventId, provider: PROVIDER, topic };
  await enqueueWebhookIngestJob(webhookIngestJobName(PROVIDER, topic), job);
}

/** `sha256=` + HMAC-SHA256(raw body, META_APP_SECRET), timing-safe compare. */
function verifyMetaSignature(rawBody: string, signatureHeader: string | null, secret: string): boolean {
  if (!signatureHeader) return false;
  const prefix = "sha256=";
  if (!signatureHeader.startsWith(prefix)) return false;
  const provided = signatureHeader.slice(prefix.length);
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(provided, "hex");
  const b = Buffer.from(digest, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Best-effort `entry[0].changes[0].field` (e.g. "messages", "statuses") for bookkeeping. */
function firstChangeField(payload: Record<string, unknown>): string | null {
  const entries = payload["entry"];
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const changes = (entries[0] as Record<string, unknown>)?.["changes"];
  if (!Array.isArray(changes) || changes.length === 0) return null;
  const field = (changes[0] as Record<string, unknown>)?.["field"];
  return typeof field === "string" ? field : null;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const log = createLogger("api.webhooks.whatsapp");
