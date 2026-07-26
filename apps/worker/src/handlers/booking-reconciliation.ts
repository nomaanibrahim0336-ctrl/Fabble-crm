import type { SupabaseClient } from "@supabase/supabase-js";
import { log } from "@fabble/shared";

/**
 * Self-heals (or surfaces) orders stuck in `status = 'booked'` with no
 * matching `shipments` row.
 *
 * Both `POST /api/orders/:id/book-courier` and `POST /api/orders/bulk/book`
 * flip an order to `booked` and call the courier BEFORE inserting the
 * `shipments` row, deliberately never revert that status if the insert
 * itself then fails (reverting would let a retry book a second, duplicate
 * shipment against a CN the courier already issued) -- so a DB hiccup, a
 * timeout, or (worst case) a crash mid-way through the Leopards batch-
 * booking loop leaves an order showing "Booked" with no CN, no tracking,
 * and no way for `courier-tracking-poll` to ever pick it up (that job only
 * looks at existing `shipments` rows).
 *
 * Both routes now write a `courier.shipment_persist_failed` audit_log entry
 * with the real courier response (cn_number, label_url, ...) the instant
 * that insert fails, specifically so this sweep has something durable to
 * recover from instead of guessing. When that record exists, the missing
 * `shipments` row is inserted directly from it (safe -- it's the courier's
 * own confirmed response, not a speculative re-query). When it doesn't
 * (e.g. an orphan that predates this fix, or a crash before even the audit
 * log write completed), the order is flagged via `order_timeline` instead
 * of a status change no failure mode here justifies automating.
 */

const GRACE_PERIOD_MS = 15 * 60 * 1000;
const ORPHAN_EVENT = "booking_reconciliation_orphan_detected";
const RECOVERED_EVENT = "booking_reconciliation_recovered";

interface OrphanCandidate {
  id: string;
  order_number: string | null;
  updated_at: string;
}

interface ShipmentPersistFailedAudit {
  courier?: string;
  cn_number?: string;
  label_url?: string | null;
  cod_amount?: number | null;
  weight_grams?: number | null;
  pieces?: number | null;
}

export async function runBookingReconciliation(supabase: SupabaseClient): Promise<void> {
  const cutoff = new Date(Date.now() - GRACE_PERIOD_MS).toISOString();

  // Grace period: an in-flight booking request's own gap between claiming
  // `status='booked'` and inserting its `shipments` row is normally
  // sub-second — this just keeps the sweep from racing (and misdiagnosing)
  // a booking that's still genuinely in progress.
  const { data: bookedOrders, error } = await supabase
    .from("orders")
    .select("id, order_number, updated_at")
    .eq("status", "booked")
    .lt("updated_at", cutoff);
  if (error) throw new Error(`load booked orders for reconciliation failed: ${error.message}`);
  if (!bookedOrders || bookedOrders.length === 0) {
    log("info", "worker.booking-reconciliation", "reconciliation complete", { scanned: 0, orphans: 0 });
    return;
  }

  const orderIds = bookedOrders.map((o) => o.id);
  const { data: shipmentRows } = await supabase.from("shipments").select("order_id").in("order_id", orderIds);
  const hasShipment = new Set((shipmentRows ?? []).map((s) => s.order_id));

  const orphans = (bookedOrders as OrphanCandidate[]).filter((o) => !hasShipment.has(o.id));
  if (orphans.length === 0) {
    log("info", "worker.booking-reconciliation", "reconciliation complete", { scanned: bookedOrders.length, orphans: 0 });
    return;
  }

  let recovered = 0;
  let flagged = 0;

  for (const order of orphans) {
    const { data: auditRow } = await supabase
      .from("audit_log")
      .select("after")
      .eq("entity_type", "order")
      .eq("entity_id", order.id)
      .eq("action", "courier.shipment_persist_failed")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ after: ShipmentPersistFailedAudit }>();

    const rescue = auditRow?.after;
    if (rescue?.courier && rescue.cn_number) {
      const { error: insertError } = await supabase.from("shipments").insert({
        order_id: order.id,
        courier: rescue.courier,
        cn_number: rescue.cn_number,
        label_url: rescue.label_url ?? null,
        cod_amount: rescue.cod_amount ?? null,
        weight_grams: rescue.weight_grams ?? null,
        pieces: rescue.pieces ?? 1,
        status: "booked",
        status_raw: "Booked",
      });
      if (!insertError) {
        await supabase.from("order_timeline").insert({
          order_id: order.id,
          event: RECOVERED_EVENT,
          detail: { courier: rescue.courier, cn_number: rescue.cn_number },
          actor: "system:booking-reconciliation",
        });
        recovered += 1;
        continue;
      }
      log("error", "worker.booking-reconciliation", "recovery insert failed, flagging instead", {
        orderId: order.id,
        error: insertError.message,
      });
    }

    // No recoverable record (or the recovery insert itself failed) — flag
    // once, not on every sweep, so an unresolved orphan doesn't spam the
    // order's timeline every cadence until a human clears it.
    const { data: alreadyFlagged } = await supabase
      .from("order_timeline")
      .select("id")
      .eq("order_id", order.id)
      .eq("event", ORPHAN_EVENT)
      .limit(1)
      .maybeSingle();
    if (!alreadyFlagged) {
      await supabase.from("order_timeline").insert({
        order_id: order.id,
        event: ORPHAN_EVENT,
        detail: { order_number: order.order_number, booked_at: order.updated_at },
        actor: "system:booking-reconciliation",
      });
    }
    flagged += 1;
  }

  log("info", "worker.booking-reconciliation", "reconciliation complete", {
    scanned: bookedOrders.length,
    orphans: orphans.length,
    recovered,
    flagged,
  });
}
