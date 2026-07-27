import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canTransitionOrderStatus, INVENTORY_COMMITTED_STATUSES, type OrderStatus, type ShipmentStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedLeopardsClient, getConnectedPostExClient, reconcilePostExPortalShipments } from "@fabble/couriers";
import { releaseInventoryOnReturn } from "@/lib/inventory";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Shipment statuses that map onto an order status of the same name. */
const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
  cancelled: "cancelled",
};

/** Minimal shape both couriers' bulk-status calls are reduced to for reconciliation. */
interface LatestStatus {
  status: ShipmentStatus;
  statusRaw: string;
  deliveryDate: string | null;
}

interface SyncOutcome {
  courier: string;
  scanned: number;
  updated: number;
  imported?: number;
  error?: string;
}

/**
 * Applies the same status/order-timeline update logic as
 * `/api/shipments/:id/track` to every non-terminal shipment of one courier,
 * given a CN → latest-status lookup already fetched from that courier's API.
 */
async function reconcileCourierShipments(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  courier: string,
  byCn: Map<string, LatestStatus>,
  actorId: string,
): Promise<SyncOutcome> {
  const { data: shipments, error: loadError } = await supabase
    .from("shipments")
    .select("id, order_id, cn_number, status")
    .eq("courier", courier)
    .not("status", "in", "(delivered,returned,lost,cancelled)")
    .not("cn_number", "is", null);
  if (loadError) return { courier, scanned: 0, updated: 0, error: loadError.message };

  let updated = 0;
  for (const shipment of shipments ?? []) {
    const latest = shipment.cn_number ? byCn.get(shipment.cn_number) : undefined;
    if (!latest || latest.status === shipment.status) continue;

    const shipmentUpdate: Record<string, unknown> = {
      status: latest.status,
      status_raw: latest.statusRaw,
      last_polled_at: new Date().toISOString(),
    };
    if (latest.status === "delivered" && latest.deliveryDate) shipmentUpdate.delivered_at = latest.deliveryDate;
    if (latest.status === "returned" && latest.deliveryDate) shipmentUpdate.returned_at = latest.deliveryDate;

    const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
    if (updateError) continue;
    updated += 1;

    const { data: order } = await supabase
      .from("orders")
      .select("id, status")
      .eq("id", shipment.order_id)
      .maybeSingle();
    const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[latest.status];
    if (order && targetOrderStatus && canTransitionOrderStatus(order.status as OrderStatus, targetOrderStatus)) {
      await supabase.from("orders").update({ status: targetOrderStatus }).eq("id", order.id);
      if (targetOrderStatus === "returned") {
        await releaseInventoryOnReturn(admin, order.id);
      }
      if (
        targetOrderStatus === "cancelled" &&
        INVENTORY_COMMITTED_STATUSES.includes(order.status as OrderStatus)
      ) {
        await releaseInventoryOnReturn(admin, order.id);
      }
    }

    await supabase.from("order_timeline").insert({
      order_id: shipment.order_id,
      event: latest.status === "cancelled" ? "shipment_cancelled" : "shipment_status_changed",
      detail: { courier, cn_number: shipment.cn_number, status: latest.status, status_raw: latest.statusRaw },
      actor: `user:${actorId}`,
    });
  }

  return { courier, scanned: shipments?.length ?? 0, updated };
}

/**
 * POST /api/shipments/sync — manual "Sync now" bulk refresh (spec 5.5).
 * Runs for every connected courier that supports a bulk status lookup
 * (Leopards' `getBookedPacketLastStatus`, PostEx's `get-all-order`) instead
 * of tracking each CN individually, applying the same status/order-timeline
 * update logic as `/api/shipments/:id/track`. Couriers that aren't
 * connected are silently skipped rather than failing the whole sync — the
 * response reports which couriers actually ran.
 */
export async function POST() {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const admin = createAdminClient();
  const fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const toDate = new Date().toISOString().slice(0, 10);

  const outcomes: SyncOutcome[] = [];

  const leopards = await getConnectedLeopardsClient(supabase);
  if (leopards) {
    try {
      const statuses = await leopards.getLastStatusByDateRange(fromDate, toDate);
      const byCn = new Map(statuses.map((s) => [s.cnNumber, s]));
      outcomes.push(await reconcileCourierShipments(supabase, admin, "leopards", byCn, check.auth.user.id));
    } catch (err) {
      outcomes.push({
        courier: "leopards",
        scanned: 0,
        updated: 0,
        error: err instanceof Error ? err.message : "Leopards sync failed.",
      });
    }
  }

  const postex = await getConnectedPostExClient(supabase);
  if (postex) {
    try {
      const outcome = await reconcilePostExPortalShipments(supabase, admin, postex, {
        fromDate,
        toDate,
        actor: `user:${check.auth.user.id}`,
        onReleaseCommittedHold: async (orderId) => {
          await releaseInventoryOnReturn(admin, orderId);
        },
      });
      outcomes.push({
        courier: "postex",
        scanned: outcome.scanned,
        updated: outcome.updated,
        imported: outcome.imported,
        error: outcome.error,
      });
    } catch (err) {
      outcomes.push({
        courier: "postex",
        scanned: 0,
        updated: 0,
        error: err instanceof Error ? err.message : "PostEx sync failed.",
      });
    }
  }

  if (outcomes.length === 0) {
    return apiError(
      503,
      "COURIER_UNAVAILABLE",
      "No courier with bulk sync support (Leopards or PostEx) is connected. Connect one in Settings → Integrations.",
    );
  }

  return NextResponse.json({
    scanned: outcomes.reduce((sum, o) => sum + o.scanned, 0),
    updated: outcomes.reduce((sum, o) => sum + o.updated, 0),
    imported: outcomes.reduce((sum, o) => sum + (o.imported ?? 0), 0),
    couriers: outcomes,
  });
}
