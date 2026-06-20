import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/advice — packets Leopards is holding for our instruction
 * (failed delivery attempts awaiting a decision). This is the "Action
 * Required" queue: each item can be released for another delivery attempt
 * ('RA') or sent back to us ('RT') via POST below.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const items = await leopards.getAdviceList();
    return NextResponse.json({ items });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load advice list.");
  }
}

/**
 * POST /api/courier/advice — instructs Leopards on one or more held packets:
 * `{ items: [{ id, cn_number, status: "RA" | "RT", remarks }] }`. This is
 * the API-native equivalent of filing a complaint to stop a return — 'RT'
 * tells Leopards to send the packet back; 'RA' tells it to attempt delivery
 * again.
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
        typeof (item as Record<string, unknown>).id === "number" &&
        typeof (item as Record<string, unknown>).cn_number === "string" &&
        ((item as Record<string, unknown>).status === "RA" || (item as Record<string, unknown>).status === "RT") &&
        typeof (item as Record<string, unknown>).remarks === "string",
    )
  ) {
    return apiError(
      400,
      "INVALID_BODY",
      "'items' must be a non-empty array of { id: number, cn_number: string, status: 'RA' | 'RT', remarks: string }.",
    );
  }

  const supabase = createClient();
  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  const typedItems = items as { id: number; cn_number: string; status: "RA" | "RT"; remarks: string }[];
  try {
    await leopards.updateAdvice(
      typedItems.map((item) => ({ id: item.id, cnNumber: item.cn_number, status: item.status, remarks: item.remarks })),
    );
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to update advice.");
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
        detail: { courier: "leopards", cn_number: item.cn_number, status: item.status, remarks: item.remarks },
        actor: `user:${check.auth.user.id}`,
      });
    }
  }

  return NextResponse.json({ updated: typedItems.length });
}
