import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_CN_NUMBERS = 50;
/** PostEx has no bulk payment-status endpoint — each CN is a separate call, so cap it lower than Leopards' bulk lookups. */
const MAX_POSTEX_CN_NUMBERS = 20;

/**
 * GET /api/courier/billing — financial reconciliation data for the COD
 * Reconciliation tab (spec 6.7).
 *
 * Default (Leopards): payment/settlement status and shipping charges for up
 * to 50 CNs (`?cn_numbers=a,b,c`), plus the full invoice/cheque history
 * (`getInvoices`) when no CNs are given.
 *
 * `?courier=postex`: COD settlement status for up to 20 CNs via PostEx's
 * per-order Payment Status API (`?cn_numbers=a,b,c`, required — PostEx has
 * no bulk equivalent of Leopards' `getInvoices`/`getPaymentDetails`).
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const url = new URL(request.url);
  const courier = url.searchParams.get("courier") === "postex" ? "postex" : "leopards";

  if (courier === "postex") {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) {
      return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
    }
    const cnParam = url.searchParams.get("cn_numbers");
    const cnNumbers = cnParam
      ? cnParam.split(",").map((s) => s.trim()).filter(Boolean).slice(0, MAX_POSTEX_CN_NUMBERS)
      : [];
    if (cnNumbers.length === 0) {
      return apiError(400, "INVALID_QUERY", "'cn_numbers' is required for PostEx (no bulk payment-status endpoint exists).");
    }
    try {
      const payments = await Promise.all(
        cnNumbers.map(async (cn) => {
          try {
            return await postex.getPaymentStatus(cn);
          } catch {
            return null; // a CN PostEx doesn't recognize — skip rather than fail the whole batch
          }
        }),
      );
      return NextResponse.json({ payments: payments.filter(Boolean) });
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load PostEx payment status.");
    }
  }

  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  const cnParam = url.searchParams.get("cn_numbers");
  const cnNumbers = cnParam
    ? cnParam
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, MAX_CN_NUMBERS)
    : [];

  try {
    if (cnNumbers.length > 0) {
      const [payments, charges] = await Promise.all([
        leopards.getPaymentDetails(cnNumbers),
        leopards.getShippingCharges(cnNumbers),
      ]);
      return NextResponse.json({ payments, charges });
    }
    const invoices = await leopards.getInvoices();
    return NextResponse.json({ invoices });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load billing data.");
  }
}
