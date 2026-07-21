import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface PendingPickupShipment {
  cnNumber: string;
  orderRef: string;
  codAmount: number;
  bookingDate: string;
}

/**
 * GET /api/courier/pending-pickup?courier=leopards|postex&from=&to= —
 * every shipment booked with the courier in a date range that hasn't been
 * picked up yet, plus a total count/COD value — the same "booked but not
 * picked" summary Leopards' own merchant portal shows on its Load Sheet
 * page, and PostEx's on its Un-booked Orders page. Feeds directly into
 * "Generate load sheet" so a batch can be built from a date range instead
 * of typing individual CN numbers.
 *
 * Leopards: `getBookedPacketLastStatus` returns every packet booked in the
 * range at its LATEST status — filtered here to `status === "booked"`
 * (booked, not yet picked/in transit/delivered/etc).
 * PostEx: `get-unbooked-orders` already returns only not-yet-picked orders
 * for the range, no filtering needed.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const courier = url.searchParams.get("courier") === "postex" ? "postex" : "leopards";
  const fromDate = url.searchParams.get("from");
  const toDate = url.searchParams.get("to");
  if (!fromDate || !toDate) {
    return apiError(400, "INVALID_QUERY", "'from' and 'to' (yyyy-mm-dd) are required.");
  }

  const supabase = createClient();

  if (courier === "postex") {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) {
      return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
    }
    try {
      const orders = await postex.getUnbookedOrders(fromDate, toDate);
      const shipments: PendingPickupShipment[] = orders.map((o) => ({
        cnNumber: o.trackingNumber,
        orderRef: o.orderRefNumber,
        codAmount: o.invoicePayment,
        bookingDate: o.transactionDate,
      }));
      return NextResponse.json({
        courier,
        shipments,
        totalCount: shipments.length,
        totalAmount: shipments.reduce((sum, s) => sum + s.codAmount, 0),
      });
    } catch (err) {
      return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load PostEx un-booked orders.");
    }
  }

  const leopards = await getConnectedLeopardsClient(supabase);
  if (!leopards) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }
  try {
    const statuses = await leopards.getLastStatusByDateRange(fromDate, toDate);
    const shipments: PendingPickupShipment[] = statuses
      .filter((s) => s.status === "booked")
      .map((s) => ({
        cnNumber: s.cnNumber,
        orderRef: "",
        codAmount: Number(s.codValue) || 0,
        bookingDate: s.bookingDate,
      }));
    return NextResponse.json({
      courier,
      shipments,
      totalCount: shipments.length,
      totalAmount: shipments.reduce((sum, s) => sum + s.codAmount, 0),
    });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to load Leopards booked-packet status.");
  }
}
