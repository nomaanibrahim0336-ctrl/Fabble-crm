import { NextResponse } from "next/server";
import { z } from "zod";
import {
  canTransitionOrderStatus,
  normalizeLeopardsPushStatus,
  SHIPMENT_TERMINAL_STATUSES,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

import { getConnectedLeopardsCredentials, verifyLeopardsPushSecret } from "@/lib/couriers/leopards";
import { releaseInventoryOnReturn } from "@/lib/inventory";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const RATE_LIMIT = { limit: 60, windowSeconds: 10 };

/** Header Leopards' Push API sends the shared secret in — configured as the "Push API Header" value on their portal. */
const PUSH_SECRET_HEADER = "x-leopards-secret";

/** Shipment statuses that should also advance the order's status. */
const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
};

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
 * No session auth — Leopards has no user session — secured instead by the
 * shared secret header, verified timing-safe. Applies the same
 * status/order-timeline update logic as `/api/shipments/sync` and
 * `/api/shipments/:id/track`.
 */
export async function POST(request: Request) {
  const rateLimit = await checkRateLimit("webhooks:leopards", getClientIp(request), RATE_LIMIT.limit, RATE_LIMIT.windowSeconds);
  if (!rateLimit.allowed) {
    return pushResponse(0, ["Too many requests."], 429);
  }

  const supabase = createAdminClient();

  const credentials = await getConnectedLeopardsCredentials(supabase);
  if (!credentials || !verifyLeopardsPushSecret(request.headers.get(PUSH_SECRET_HEADER), credentials.webhook_secret)) {
    return pushResponse(0, ["Missing or invalid X-Leopards-Secret header."], 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return pushResponse(0, ["Request body must be valid JSON."], 400);
  }

  const parsed = pushBodySchema.safeParse(body);
  if (!parsed.success) {
    return pushResponse(0, parsed.error.issues.map((issue) => issue.message), 400);
  }

  for (const item of parsed.data.data) {
    const cnNumber = String(item.cn_number);
    const status = normalizeLeopardsPushStatus(item.status);

    const { data: shipment } = await supabase
      .from("shipments")
      .select("id, order_id, status")
      .eq("courier", "leopards")
      .eq("cn_number", cnNumber)
      .maybeSingle<{ id: string; order_id: string; status: ShipmentStatus }>();
    if (!shipment || shipment.status === status) continue;
    // A shipment already in a terminal state (delivered/returned/lost/
    // cancelled) must never be overwritten by a later push — matches
    // /api/shipments/sync, which excludes these from its poll entirely.
    // Guards against unmapped Leopards status codes normalizing to
    // 'in_transit' and regressing a completed delivery.
    if (SHIPMENT_TERMINAL_STATUSES.includes(shipment.status)) continue;

    const shipmentUpdate: Record<string, unknown> = {
      status,
      status_raw: item.status,
      last_polled_at: new Date().toISOString(),
    };
    if (status === "delivered") shipmentUpdate.delivered_at = item.activity_date ?? new Date().toISOString();
    if (status === "returned") shipmentUpdate.returned_at = item.activity_date ?? new Date().toISOString();

    const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
    if (updateError) continue;

    const { data: order } = await supabase
      .from("orders")
      .select("id, status")
      .eq("id", shipment.order_id)
      .maybeSingle<{ id: string; status: OrderStatus }>();
    const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[status];
    if (order && targetOrderStatus && canTransitionOrderStatus(order.status, targetOrderStatus)) {
      await supabase.from("orders").update({ status: targetOrderStatus }).eq("id", order.id);
      // The committed-inventory hold placed at confirm-time is never
      // released except on cancel -- a courier-confirmed return means the
      // stock is physically back, so release it here too.
      if (targetOrderStatus === "returned") {
        await releaseInventoryOnReturn(supabase, order.id);
      }
    }

    await supabase.from("order_timeline").insert({
      order_id: shipment.order_id,
      event: "shipment_status_changed",
      detail: { courier: "leopards", cn_number: cnNumber, status, status_raw: item.status, reason: item.reason ?? null },
      actor: "system:leopards-push",
    });
  }

  return pushResponse(1, [], 202);
}
