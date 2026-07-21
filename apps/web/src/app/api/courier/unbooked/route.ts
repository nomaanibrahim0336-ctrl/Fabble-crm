import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/courier/unbooked — PostEx orders created but not yet picked up
 * (`get-unbooked-orders`), queried live from PostEx rather than our own DB.
 * A reconciliation check: an order PostEx shows here with no matching
 * `shipments` row locally (or vice versa) means the two systems have
 * drifted — the same class of issue the Leopards orphaned-CN incident this
 * session diagnosed manually via direct SQL, now checkable from the UI for
 * PostEx. Query params: `from`, `to` (yyyy-mm-dd, both required).
 * PostEx-only — Leopards has no equivalent live "unbooked" list (our own
 * `packed`-status orders already serve that purpose there).
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const fromDate = url.searchParams.get("from");
  const toDate = url.searchParams.get("to");
  if (!fromDate || !toDate) {
    return apiError(400, "INVALID_QUERY", "'from' and 'to' (yyyy-mm-dd) are required.");
  }

  const supabase = createClient();
  const postex = await getConnectedPostExClient(supabase);
  if (!postex) {
    return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
  }

  try {
    const orders = await postex.getUnbookedOrders(fromDate, toDate);
    return NextResponse.json({ orders });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load PostEx un-booked orders.");
  }
}
