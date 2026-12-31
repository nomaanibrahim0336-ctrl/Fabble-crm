import type { SupabaseClient } from "@supabase/supabase-js";
import {
  canTransitionOrderStatus,
  INVENTORY_COMMITTED_STATUSES,
  resolveLeopardsStatus,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

import { appendObservedStatus, courierTimestamp } from "./http";
import type { LeopardsClient, LeopardsLastStatus } from "./leopards";

const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
  cancelled: "cancelled",
};

export interface LeopardsReconcileOutcome {
  courier: "leopards";
  scanned: number;
  updated: number;
  imported: number;
  error?: string;
}

function normalizeOrderRef(ref: string): string {
  return ref.replace(/^#+/, "").trim();
}

async function findOrderForLeopardsRef(
  supabase: SupabaseClient,
  orderRef: string,
): Promise<{ id: string; status: OrderStatus } | null> {
  const base = normalizeOrderRef(orderRef);
  if (!base) return null;
  const candidates = [base, `#${base}`, `HUB-${base}`, base.toUpperCase(), `HUB-${base.toUpperCase()}`];
  for (const orderNumber of candidates) {
    const { data } = await supabase
      .from("orders")
      .select("id, status")
      .eq("order_number", orderNumber)
      .maybeSingle<{ id: string; status: OrderStatus }>();
    if (data) return data;
  }
  return null;
}

function orderStatusForShipment(status: ShipmentStatus): OrderStatus {
  if (status === "cancelled") return "cancelled";
  if (status === "delivered") return "delivered";
  if (status === "returned") return "returned";
  if (status === "in_transit" || status === "out_for_delivery") return status;
  return "booked";
}

async function createOrderForPortalShipment(
  admin: SupabaseClient,
  remote: LeopardsLastStatus,
  consigneeName?: string,
): Promise<{ id: string; status: OrderStatus } | null> {
  const { data: orderNumber, error: rpcError } = await admin.rpc<string>("generate_order_number");
  if (rpcError || !orderNumber) return null;

  const orderStatus = orderStatusForShipment(remote.status);
  const cod = Number.parseFloat(remote.codValue) || 0;

  const { data, error } = await admin
    .from("orders")
    .insert({
      order_number: orderNumber,
      channel: "manual",
      status: orderStatus,
      payment_method: "cod",
      payment_status: "pending",
      subtotal: cod,
      shipping_fee: 0,
      discount: 0,
      total: cod,
      shipping_name: consigneeName ?? "Leopards portal",
      shipping_phone: null,
      shipping_address: null,
      shipping_city: null,
    })
    .select("id, status")
    .maybeSingle<{ id: string; status: OrderStatus }>();
  if (error || !data) return null;

  await admin.from("order_timeline").insert({
    order_id: data.id,
    event: "leopards_portal_order_imported",
    detail: {
      tracking_number: remote.cnNumber,
      status_raw: remote.statusRaw,
    },
    actor: "system:leopards-reconcile",
  });

  return data;
}

async function applyShipmentStatusChange(
  supabase: SupabaseClient,
  shipment: {
    id: string;
    order_id: string;
    cn_number: string | null;
    status: ShipmentStatus;
    status_raw?: string | null;
    delivered_at?: string | null;
    returned_at?: string | null;
    tracking_history?: unknown;
  },
  remote: LeopardsLastStatus,
  actor: string,
  onReleaseCommittedHold?: (orderId: string) => Promise<void>,
  onOrderStatusApplied?: (orderId: string, targetOrderStatus: OrderStatus) => Promise<void>,
): Promise<boolean> {
  if (remote.statusKnown === false) {
    // Preserve the last verified state, but expose the courier's actual text.
    await supabase.from("shipments").update({ status_raw: remote.statusRaw, last_polled_at: new Date().toISOString() }).eq("id", shipment.id);
    return false;
  }
  if (remote.status === shipment.status) {
    const date = courierTimestamp(remote.deliveryDate);
    const missingDate = date && remote.status === "delivered" && !shipment.delivered_at;
    const rawChanged = Boolean(remote.statusRaw && remote.statusRaw !== shipment.status_raw);
    if (!rawChanged && !missingDate) return false;
    const observedAt = new Date().toISOString();
    const { error } = await supabase.from("shipments").update({
      ...(rawChanged ? { status_raw: remote.statusRaw } : {}),
      last_polled_at: observedAt,
      ...(date && remote.status === "delivered" && !shipment.delivered_at ? { delivered_at: date } : {}),
      ...(rawChanged ? { tracking_history: appendObservedStatus(shipment.tracking_history, {
        status: remote.status, statusRaw: remote.statusRaw, description: remote.statusRaw, timestamp: observedAt,
      }) } : {}),
    }).eq("id", shipment.id);
    return !error;
  }

  const observedAt = new Date().toISOString();
  const shipmentUpdate: Record<string, unknown> = {
    status: remote.status,
    status_raw: remote.statusRaw || remote.status,
    last_polled_at: observedAt,
    // See appendObservedStatus in ./http — builds the journey out of observed
    // transitions, since the bulk status list carries no scan history.
    tracking_history: appendObservedStatus(shipment.tracking_history, {
      status: remote.status,
      statusRaw: remote.statusRaw || remote.status,
      description: remote.statusRaw || remote.status,
      timestamp: courierTimestamp(remote.deliveryDate) ?? observedAt,
    }),
  };
  const eventDate = courierTimestamp(remote.deliveryDate);
  if (remote.status === "delivered" && eventDate) shipmentUpdate.delivered_at = eventDate;
  if (remote.status === "returned" && eventDate) shipmentUpdate.returned_at = eventDate;

  const { error: updateError } = await supabase.from("shipments").update(shipmentUpdate).eq("id", shipment.id);
  if (updateError) return false;

  const { data: order } = await supabase
    .from("orders")
    .select("id, status")
    .eq("id", shipment.order_id)
    .maybeSingle<{ id: string; status: OrderStatus }>();
  const targetOrderStatus = SHIPMENT_TO_ORDER_STATUS[remote.status];
  if (order && targetOrderStatus && canTransitionOrderStatus(order.status, targetOrderStatus)) {
    await supabase.from("orders").update({ status: targetOrderStatus }).eq("id", order.id);
    if (targetOrderStatus === "cancelled" && INVENTORY_COMMITTED_STATUSES.includes(order.status) && onReleaseCommittedHold) {
      await onReleaseCommittedHold(order.id);
    }
    if (onOrderStatusApplied) {
      await onOrderStatusApplied(order.id, targetOrderStatus);
    }
  }

  await supabase.from("order_timeline").insert({
    order_id: shipment.order_id,
    event: remote.status === "cancelled" ? "shipment_cancelled" : "shipment_status_changed",
    detail: {
      courier: "leopards",
      cn_number: shipment.cn_number,
      status: remote.status,
      status_raw: remote.statusRaw,
      source: "leopards_reconcile",
    },
    actor,
  });
  return true;
}

function extractOrderRefFromShipmentDetail(record: Record<string, unknown>): string | null {
  const candidates = [
    record.booked_packet_order_id,
    record.shipment_order_id,
    record.order_id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
    if (typeof c === "number") return String(c);
  }
  return null;
}

async function resolveOrderForCn(
  supabase: SupabaseClient,
  _client: LeopardsClient,
  cnNumber: string,
): Promise<{ id: string; status: OrderStatus } | null> {
  const { data: linkedShipment } = await supabase
    .from("shipments")
    .select("order_id")
    .eq("cn_number", cnNumber)
    .maybeSingle<{ order_id: string }>();
  if (linkedShipment?.order_id) {
    const { data: order } = await supabase
      .from("orders")
      .select("id, status")
      .eq("id", linkedShipment.order_id)
      .maybeSingle<{ id: string; status: OrderStatus }>();
    if (order) return order;
  }

  return null;
}

async function importPortalShipment(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  client: LeopardsClient,
  remote: LeopardsLastStatus,
  actor: string,
  orderHint?: { id: string; status: OrderStatus },
): Promise<boolean> {
  let order = orderHint ?? null;
  if (!order) {
    order = await resolveOrderForCn(supabase, client, remote.cnNumber);
  }
  if (!order) {
    try {
      const details = await client.getShipmentDetailsByOrderId([remote.cnNumber]);
      const ref = details[0] ? extractOrderRefFromShipmentDetail(details[0]) : null;
      if (ref) order = await findOrderForLeopardsRef(supabase, ref);
    } catch {
      /* CN is not an order id */
    }
  }
  if (!order) {
    let consigneeName: string | undefined;
    try {
      const logs = await client.getActivityLog({ cnNumber: remote.cnNumber, length: 1 });
      consigneeName = logs[0]?.consigneeName || undefined;
    } catch {
      /* optional */
    }
    order = await createOrderForPortalShipment(admin, remote, consigneeName);
  }
  if (!order) return false;

  const { error: insertError } = await supabase.from("shipments").insert({
    order_id: order.id,
    courier: "leopards",
    cn_number: remote.cnNumber,
    cod_amount: Number.parseFloat(remote.codValue) || null,
    pieces: 1,
    status: remote.status,
    status_raw: remote.statusRaw || remote.status,
    ...(remote.status === "delivered" && courierTimestamp(remote.deliveryDate) ? { delivered_at: courierTimestamp(remote.deliveryDate) } : {}),
    last_polled_at: new Date().toISOString(),
  });
  if (insertError) return false;

  await supabase.from("order_timeline").insert({
    order_id: order.id,
    event: "shipment_booked",
    detail: {
      courier: "leopards",
      cn_number: remote.cnNumber,
      source: "leopards_portal_import",
      status_raw: remote.statusRaw,
    },
    actor,
  });
  return true;
}

/**
 * Pulls Leopards last-status for a date range, imports portal-only CNs into
 * `shipments` (and stub orders when needed), and updates statuses.
 */
export async function reconcileLeopardsPortalShipments(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  client: LeopardsClient,
  opts: {
    fromDate: string;
    toDate: string;
    actor: string;
    onReleaseCommittedHold?: (orderId: string) => Promise<void>;
    onOrderStatusApplied?: (orderId: string, targetOrderStatus: OrderStatus) => Promise<void>;
  },
): Promise<LeopardsReconcileOutcome> {
  const db = admin;
  const remotePackets = await client.getLastStatusByDateRange(opts.fromDate, opts.toDate);
  const cnNumbers = remotePackets.map((p) => p.cnNumber).filter(Boolean);
  if (cnNumbers.length === 0) {
    return { courier: "leopards", scanned: 0, updated: 0, imported: 0 };
  }

  const { data: existingRows, error: loadError } = await db
    .from("shipments")
    .select("id, order_id, cn_number, status, status_raw, delivered_at, returned_at, tracking_history")
    .eq("courier", "leopards")
    .in("cn_number", cnNumbers);
  if (loadError) {
    return { courier: "leopards", scanned: 0, updated: 0, imported: 0, error: loadError.message };
  }

  const byCn = new Map(
    (existingRows ?? []).map((s) => [
      s.cn_number as string,
      s as { id: string; order_id: string; cn_number: string | null; status: ShipmentStatus },
    ]),
  );

  let updated = 0;
  let imported = 0;
  let unrecognized = 0;

  for (const remote of remotePackets) {
    if (remote.statusKnown === false) unrecognized += 1;
    const existing = byCn.get(remote.cnNumber);
    if (existing) {
      const changed = await applyShipmentStatusChange(
        db,
        existing,
        remote,
        opts.actor,
        opts.onReleaseCommittedHold,
        opts.onOrderStatusApplied,
      );
      if (changed) updated += 1;
      continue;
    }

    // A new shipment cannot be assigned a trustworthy normalized state.
    if (remote.statusKnown === false) continue;
    const ok = await importPortalShipment(db, admin, client, remote, opts.actor);
    if (ok) imported += 1;
  }

  return {
    courier: "leopards",
    scanned: remotePackets.length,
    updated,
    imported,
    ...(unrecognized ? { error: `${unrecognized} courier status(es) could not be recognized; check the raw tracking status.` } : {}),
  };
}

/** Import or refresh one CN after a push when no local row exists yet. */
export async function reconcileSingleLeopardsTracking(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  client: LeopardsClient,
  cnNumber: string,
  actor: string,
  opts?: {
    pushStatusRaw?: string;
    onReleaseCommittedHold?: (orderId: string) => Promise<void>;
    onOrderStatusApplied?: (orderId: string, targetOrderStatus: OrderStatus) => Promise<void>;
  },
): Promise<void> {
  const toDate = new Date().toISOString().slice(0, 10);
  const fromDate = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const batch = await client.getLastStatusByDateRange(fromDate, toDate);
  const fromBatch = batch.find((p) => p.cnNumber === cnNumber);

  let remote: LeopardsLastStatus | null = fromBatch ?? null;
  if (!remote) {
    const history = await client.track(cnNumber);
    const last = history.at(-1);
    const statusRaw = opts?.pushStatusRaw ?? last?.statusRaw ?? "";
    const mapped = opts?.pushStatusRaw ? resolveLeopardsStatus(opts.pushStatusRaw) : null;
    const status = opts?.pushStatusRaw ? (mapped ?? "in_transit") : (last?.status ?? "booked");
    remote = {
      cnNumber,
      status,
      statusKnown: opts?.pushStatusRaw ? mapped !== null : (last?.statusKnown ?? false),
      statusRaw: statusRaw || status,
      codValue: "0",
      bookingDate: "",
      deliveryDate: null,
    };
  } else if (opts?.pushStatusRaw) {
    const mapped = resolveLeopardsStatus(opts.pushStatusRaw);
    remote = {
      ...remote,
      status: mapped ?? "in_transit",
      statusKnown: mapped !== null,
      statusRaw: opts.pushStatusRaw,
    };
  }

  const { data: existing } = await supabase
    .from("shipments")
    .select("id, order_id, cn_number, status, status_raw, delivered_at, returned_at, tracking_history")
    .eq("courier", "leopards")
    .eq("cn_number", cnNumber)
    .maybeSingle<{ id: string; order_id: string; cn_number: string | null; status: ShipmentStatus }>();

  if (existing) {
    await applyShipmentStatusChange(supabase, existing, remote, actor, opts?.onReleaseCommittedHold, opts?.onOrderStatusApplied);
    return;
  }

  if (remote.statusKnown === false) return;
  const imported = await importPortalShipment(supabase, admin, client, remote, actor);
  if (!imported) return;

  const { data: created } = await supabase
    .from("shipments")
    .select("id, order_id, cn_number, status, status_raw, delivered_at, returned_at, tracking_history")
    .eq("courier", "leopards")
    .eq("cn_number", cnNumber)
    .maybeSingle<{ id: string; order_id: string; cn_number: string | null; status: ShipmentStatus }>();
  if (created && created.status !== remote.status) {
    await applyShipmentStatusChange(supabase, created, remote, actor, opts?.onReleaseCommittedHold, opts?.onOrderStatusApplied);
  }
}
