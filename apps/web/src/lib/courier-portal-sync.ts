import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getConnectedLeopardsClient,
  getConnectedPostExClient,
  reconcileLeopardsPortalShipments,
  reconcilePostExPortalShipments,
} from "@fabble/couriers";

import { releaseInventoryOnReturn } from "@/lib/inventory";

export interface CourierPortalSyncOutcome {
  courier: string;
  scanned: number;
  updated: number;
  imported?: number;
  error?: string;
}

export interface CourierPortalSyncResult {
  scanned: number;
  updated: number;
  imported: number;
  couriers: CourierPortalSyncOutcome[];
}

const SYNC_WINDOW_DAYS = 30;

/**
 * Pulls PostEx/Leopards portal bookings and status into Fabble. Uses the
 * service-role client for integration credentials and all writes so sync
 * works for every role that can trigger it and portal stub orders can call
 * `generate_order_number`.
 */
export async function runCourierPortalSync(admin: SupabaseClient, actor: string): Promise<CourierPortalSyncResult> {
  const fromDate = new Date(Date.now() - SYNC_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const toDate = new Date().toISOString().slice(0, 10);

  const outcomes: CourierPortalSyncOutcome[] = [];

  const leopards = await getConnectedLeopardsClient(admin);
  if (leopards) {
    try {
      const outcome = await reconcileLeopardsPortalShipments(admin, admin, leopards, {
        fromDate,
        toDate,
        actor,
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

  const postex = await getConnectedPostExClient(admin);
  if (postex) {
    try {
      const outcome = await reconcilePostExPortalShipments(admin, admin, postex, {
        fromDate,
        toDate,
        actor,
        onReleaseCommittedHold: async (orderId) => {
          await releaseInventoryOnReturn(admin, orderId);
        },
      });
      outcomes.push({
        courier: "postex",
        scanned: outcome.scanned,
        updated: outcome.updated,
        imported: outcome.imported,
        error:
          outcome.error ??
          (outcome.importFailed
            ? `Import failed for ${outcome.importFailed} CN(s): ${(outcome.importErrors ?? []).join("; ")}`
            : undefined),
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

  return {
    scanned: outcomes.reduce((sum, o) => sum + o.scanned, 0),
    updated: outcomes.reduce((sum, o) => sum + o.updated, 0),
    imported: outcomes.reduce((sum, o) => sum + (o.imported ?? 0), 0),
    couriers: outcomes,
  };
}
