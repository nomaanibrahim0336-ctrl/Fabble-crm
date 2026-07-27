import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import {
  getConnectedLeopardsClient,
  getConnectedPostExClient,
  reconcileLeopardsPortalShipments,
  reconcilePostExPortalShipments,
} from "@fabble/couriers";
import { releaseInventoryOnReturn } from "@/lib/inventory";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface SyncOutcome {
  courier: string;
  scanned: number;
  updated: number;
  imported?: number;
  error?: string;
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
      const outcome = await reconcileLeopardsPortalShipments(supabase, admin, leopards, {
        fromDate,
        toDate,
        actor: `user:${check.auth.user.id}`,
        onReleaseCommittedHold: async (orderId) => {
          await releaseInventoryOnReturn(admin, orderId);
        },
      });
      outcomes.push({
        courier: "leopards",
        scanned: outcome.scanned,
        updated: outcome.updated,
        imported: outcome.imported,
        error: outcome.error,
      });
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
