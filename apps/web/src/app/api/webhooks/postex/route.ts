import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createLogger, QUEUE_NAMES, webhookIngestJobName, type WebhookIngestJob } from "@fabble/shared";

import { getConnectedPostExCredentials, verifyPostExWebhookSecret } from "@fabble/couriers";
import { enqueueWebhookIngestJob } from "@/lib/queue";
import { enqueueCourierSyncOnActivity } from "@/lib/sync-always-live";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const PROVIDER = "postex";
const TOPIC = "status_push";
const RATE_LIMIT = { limit: 60, windowSeconds: 10 };
const SECRET_HEADER = "x-postex-secret";

const webhookBodySchema = z.union([
  z.object({
    trackingNumber: z.string(),
    transactionStatus: z.string().optional(),
    transactionStatusMessage: z.string().optional(),
    transactionStatusMessageCode: z.string().optional(),
    orderDeliveryDate: z.string().optional(),
  }),
  z.object({
    trackingResponse: z.object({
      trackingNumber: z.string().optional(),
      transactionStatus: z.string().optional(),
      orderDeliveryDate: z.string().optional(),
      transactionStatusHistory: z
        .array(
          z.object({
            transactionStatusMessage: z.string().optional(),
            transactionStatusMessageCode: z.string().optional(),
          }),
        )
        .optional(),
    }),
    trackingNumber: z.string().optional(),
  }),
  z.object({
    dist: z.array(z.unknown()).optional(),
    data: z.array(z.unknown()).optional(),
  }),
]);

function responseOk(status = 202) {
  return NextResponse.json({ ok: true }, { status });
}

function responseError(message: string, status: number) {
  return NextResponse.json({ ok: false, error: message }, { status });
}

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit("webhooks:postex", getClientIp(request), RATE_LIMIT.limit, RATE_LIMIT.windowSeconds);
  if (!rateLimit.allowed) return responseError("Too many requests.", 429);

  const supabase = createAdminClient();
  const credentials = await getConnectedPostExCredentials(supabase);

  const headerSecret = request.headers.get(SECRET_HEADER);
  const signatureValid =
    credentials !== null && verifyPostExWebhookSecret(headerSecret, credentials.webhook_secret);

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return responseError("Unreadable request body.", 400);
  }
  const payload = parseJson(rawBody);
  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");

  if (!signatureValid) {
    const { error } = await supabase.from("webhook_events").upsert(
      {
        provider: PROVIDER,
        topic: TOPIC,
        external_id: `invalid-signature:${bodyHash}`,
        payload: payload ?? { raw: rawBody.slice(0, 10_000) },
        signature_valid: false,
        status: "skipped",
        error: "Missing or invalid X-PostEx-Secret header.",
      },
      { onConflict: "provider,external_id", ignoreDuplicates: true },
    );
    if (error) log("error", "failed to persist invalid signature event", { error: error.message });
    return responseError("Missing or invalid X-PostEx-Secret header.", 401);
  }

  if (!payload) {
    return responseError("Body must be valid JSON.", 400);
  }
  if (!payloadLooksLikePostExTracking(payload)) {
    return responseError("Payload must include a PostEx tracking number or tracking response.", 400);
  }
  const parsed = webhookBodySchema.safeParse(payload);
  if (!parsed.success) {
    log("warn", "postex webhook payload shape unusual, accepting for worker", {
      issues: parsed.error.issues.slice(0, 3).map((i) => i.message),
    });
  }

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
      const { data: existing } = await supabase
        .from("webhook_events")
        .select("id, status")
        .eq("provider", PROVIDER)
        .eq("external_id", externalId)
        .maybeSingle<{ id: string; status: string }>();
      if (existing && existing.status === "received") {
        await enqueue(existing.id).catch((err) =>
          log("error", "failed to re-enqueue duplicate postex event", {
            eventId: existing.id,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      return responseOk(202);
    }
    eventId = data.id;
  } catch (err) {
    log("error", "failed to store PostEx webhook event", { error: err instanceof Error ? err.message : String(err) });
    return responseError("Failed to store event.", 500);
  }

  try {
    await enqueue(eventId);
  } catch (err) {
    log("error", "failed to enqueue postex webhook", {
      queue: QUEUE_NAMES.WEBHOOK_INGEST,
      eventId,
      error: err instanceof Error ? err.message : String(err),
    });
    return responseError("Stored but failed to enqueue.", 500);
  }

  void enqueueCourierSyncOnActivity();

  return responseOk(202);
}

async function enqueue(webhookEventId: string): Promise<void> {
  const job: WebhookIngestJob = { webhookEventId, provider: PROVIDER, topic: TOPIC };
  await enqueueWebhookIngestJob(webhookIngestJobName(PROVIDER, TOPIC), job);
}

function parseJson(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function payloadLooksLikePostExTracking(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const root = payload as Record<string, unknown>;
  if (typeof root.trackingNumber === "string" && root.trackingNumber.trim()) return true;
  if (root.trackingResponse && typeof root.trackingResponse === "object") return true;
  if (Array.isArray(root.dist) && root.dist.length > 0) return true;
  if (Array.isArray(root.data) && root.data.length > 0) return true;
  return false;
}

const log = createLogger("api.webhooks.postex");
