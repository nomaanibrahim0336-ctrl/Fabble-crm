import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_CN_NUMBERS = 50;

/**
 * GET /api/courier/billing — financial reconciliation data for the COD
 * Reconciliation tab (spec 6.7): payment/settlement status and shipping
 * charges for up to 50 CNs (`?cn_numbers=a,b,c`), plus the full invoice/
 * cheque history (`getInvoices`) when no CNs are given.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  const url = new URL(request.url);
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
