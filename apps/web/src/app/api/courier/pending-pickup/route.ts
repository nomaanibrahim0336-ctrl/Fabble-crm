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
 * picked up yet, plus a total count/COD value. Feeds directly into
 * "Generate load sheet" so a batch can be built from a date range instead
 * of typing individual CN numbers.
 *
 * PostEx: `get-unbooked-orders` — Leopards' own documented behaviour for
 * "orders created in this range with status Un-booked" (PostEx Merchant
 * API Integration Guide §3.6), so it's called live.
 *
 * Leopards: sourced from OUR OWN `shipments` table, NOT a live Leopards
 * call. This was originally built on `getBookedPacketLastStatus`, but that
 * endpoint is undocumented anywhere in Leopards' own official plugin (it
 * appears nowhere in their WooCommerce integration's source) and was
 * confirmed live to silently omit a shipment that had genuinely been
 * sitting in "Booked" status, untouched, well within the queried range —
 * its name and behaviour both point to it being a STATUS-CHANGE activity
 * report ("last status" pushed in that window), not a booking-date report,
 * so a packet with no status activity since booking never appears in it
 * regardless of range width. Rather than keep guessing at an unverified
 * endpoint's real filter semantics, this uses the booking record we
 * actually control: any `leopards` shipment we booked in the range whose
 * cached status is still `booked`. The one tradeoff is the same staleness
 * every other "booked" badge in this app already has — if the courier has
 * since picked it up but nothing has triggered a tracking refresh yet, it
 * will still show here until "Refresh tracking"/"Sync now" catches up —
 * but that's a known, bounded risk, not a silent wrong-endpoint omission.
 * Also excludes any shipment already stamped with `loadsheet_generated_at`
 * (set by `POST /api/courier/loadsheet` on success) — once a CN has been
 * bundled into a printed manifest it shouldn't keep reappearing in later
 * searches over the same date range.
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

  // Keep the "must be connected" gate even though this path is DB-only
  // below — showing local rows for a courier that isn't even connected
  // would be confusing and inconsistent with the rest of the Courier UI.
  const leopardsConnected = (await getConnectedLeopardsClient(supabase)) !== null;
  if (!leopardsConnected) {
    return apiError(503, "COURIER_UNAVAILABLE", "Leopards is not connected. Connect it in Settings → Integrations.");
  }

  // `to` is a plain date (yyyy-mm-dd); make it inclusive of the whole day
  // when comparing against created_at's timestamp.
  const toDateExclusive = new Date(`${toDate}T00:00:00.000Z`);
  toDateExclusive.setUTCDate(toDateExclusive.getUTCDate() + 1);

  const { data: shipmentRows, error: loadError } = await supabase
    .from("shipments")
    .select("cn_number, cod_amount, created_at, orders(order_number)")
    .eq("courier", "leopards")
    .eq("status", "booked")
    .not("cn_number", "is", null)
    // Already bundled into a printed load sheet — exclude it so it doesn't
    // keep reappearing on every later search over a range that covers it.
    .is("loadsheet_generated_at", null)
    .gte("created_at", `${fromDate}T00:00:00.000Z`)
    .lt("created_at", toDateExclusive.toISOString());
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);

  const shipments: PendingPickupShipment[] = (shipmentRows ?? []).map((row) => {
    const order = Array.isArray(row.orders) ? row.orders[0] : row.orders;
    return {
      cnNumber: row.cn_number as string,
      orderRef: order?.order_number ?? "",
      codAmount: Number(row.cod_amount) || 0,
      bookingDate: row.created_at.slice(0, 10),
    };
  });

  return NextResponse.json({
    courier,
    shipments,
    totalCount: shipments.length,
    totalAmount: shipments.reduce((sum, s) => sum + s.codAmount, 0),
  });
}
