import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Shared shape both couriers' advice queues are reduced to for the UI (see `AdviceTable`). */
export interface AdviceItem {
  id: string;
  courier: "leopards" | "postex";
  cnNumber: string;
  status: string;
  reason: string;
  consigneeName: string;
  consigneeMobile: string;
}

/**
 * GET /api/courier/advice — the "Action Required" queue: packets awaiting
 * our instruction after a failed delivery attempt. Each item can be
 * released for another delivery attempt ('RA') or sent back to us ('RT')
 * via POST below.
 *
 * Leopards exposes this as a real courier-side queue (`shipperAdviceList`).
 * PostEx has no equivalent "list of held packets" endpoint — only a
 * per-tracking-number history of advice already submitted — so its queue is
 * synthesized from our own database: any PostEx shipment we've already
 * observed (via tracking sync) sitting in `failed_attempt`.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const [leopards, postex] = await Promise.all([
    getConnectedLeopardsClient(supabase),
    getConnectedPostExClient(supabase),
  ]);
  if (!leopards && !postex) {
    return apiError(
      503,
      "COURIER_UNAVAILABLE",
      "Neither Leopards nor PostEx is connected. Connect one in Settings → Integrations.",
    );
  }

  const items: AdviceItem[] = [];

  if (leopards) {
    try {
      const leopardsItems = await leopards.getAdviceList();
      items.push(
        ...leopardsItems.map((item) => ({
          id: String(item.id),
          courier: "leopards" as const,
          cnNumber: item.cnNumber,
          status: item.status,
          reason: item.reason || item.status,
          consigneeName: item.consigneeName,
          consigneeMobile: item.consigneeMobile,
        })),
      );
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load Leopards advice list.");
    }
  }

  if (postex) {
    const { data: postexShipments, error: postexError } = await supabase
      .from("shipments")
      .select("id, cn_number, status, status_raw, orders(shipping_name, shipping_phone)")
      .eq("courier", "postex")
      .eq("status", "failed_attempt")
      .not("cn_number", "is", null);
    if (postexError) return apiError(500, "DB_ERROR", postexError.message);
    for (const shipment of postexShipments ?? []) {
      const order = Array.isArray(shipment.orders) ? shipment.orders[0] : shipment.orders;
      items.push({
        id: shipment.id,
        courier: "postex",
        cnNumber: shipment.cn_number as string,
        status: "failed_attempt",
        reason: shipment.status_raw || "Delivery attempt failed",
        consigneeName: order?.shipping_name ?? "",
        consigneeMobile: order?.shipping_phone ?? "",
      });
    }
  }

  return NextResponse.json({ items });
}

/**
 * POST /api/courier/advice — instructs the relevant courier on one or more
 * held/attempted packets: `{ items: [{ id, courier, cn_number, status: "RA" | "RT", remarks }] }`.
 * 'RT' tells the courier to send the packet back to us; 'RA' tells it to
 * attempt delivery again. Leopards' `id` is its own held-packet id (from
 * `getAdviceList`); PostEx ignores `id` (its `saveShipperAdvice` only needs
 * the tracking number) and maps RA/RT onto its own `statusId` (2/1).
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const items = body?.items;
  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    !items.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>).id === "string" &&
        (item as Record<string, unknown>).courier !== undefined &&
        ((item as Record<string, unknown>).courier === "leopards" || (item as Record<string, unknown>).courier === "postex") &&
        typeof (item as Record<string, unknown>).cn_number === "string" &&
        ((item as Record<string, unknown>).status === "RA" || (item as Record<string, unknown>).status === "RT") &&
        typeof (item as Record<string, unknown>).remarks === "string",
    )
  ) {
    return apiError(
      400,
      "INVALID_BODY",
      "'items' must be a non-empty array of { id: string, courier: 'leopards' | 'postex', cn_number: string, status: 'RA' | 'RT', remarks: string }.",
    );
  }

  const supabase = createClient();
  const typedItems = items as {
    id: string;
    courier: "leopards" | "postex";
    cn_number: string;
    status: "RA" | "RT";
    remarks: string;
  }[];

  const leopardsItems = typedItems.filter((item) => item.courier === "leopards");
  const postexItems = typedItems.filter((item) => item.courier === "postex");

  if (leopardsItems.length > 0) {
    const leopards = await getConnectedLeopardsClient(supabase);
    if (!leopards) {
      return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
    }
    try {
      await leopards.updateAdvice(
        leopardsItems.map((item) => ({
          id: Number(item.id),
          cnNumber: item.cn_number,
          status: item.status,
          remarks: item.remarks,
        })),
      );
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to update Leopards advice.");
    }
  }

  if (postexItems.length > 0) {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) {
      return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
    }
    try {
      for (const item of postexItems) {
        await postex.saveShipperAdvice(item.cn_number, item.status === "RT" ? 1 : 2, item.remarks);
      }
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to save PostEx shipper advice.");
    }
  }

  for (const item of typedItems) {
    if (item.status === "RT") {
      await supabase.from("shipments").update({ status: "return_initiated" }).eq("cn_number", item.cn_number);
    }
    const { data: shipment } = await supabase
      .from("shipments")
      .select("order_id")
      .eq("cn_number", item.cn_number)
      .maybeSingle();
    if (shipment) {
      await supabase.from("order_timeline").insert({
        order_id: shipment.order_id,
        event: "courier_advice_submitted",
        detail: { courier: item.courier, cn_number: item.cn_number, status: item.status, remarks: item.remarks },
        actor: `user:${check.auth.user.id}`,
      });
    }
  }

  return NextResponse.json({ updated: typedItems.length });
}
