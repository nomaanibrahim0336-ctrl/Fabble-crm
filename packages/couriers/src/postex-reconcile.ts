import type { SupabaseClient } from "@supabase/supabase-js";
import {
  canTransitionOrderStatus,
  INVENTORY_COMMITTED_STATUSES,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

import { appendObservedStatus, courierTimestamp } from "./http";
import type { PostExClient, PostExOrderStatus } from "./postex";

const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  in_transit: "in_transit",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  failed_attempt: "failed_attempt",
  return_initiated: "returning",
  returned: "returned",
  cancelled: "cancelled",
};

export interface PostExReconcileOutcome {
  courier: "postex";
  scanned: number;
  updated: number;
  imported: number;
  importFailed?: number;
  importErrors?: string[];
  error?: string;
}

function normalizeOrderRef(ref: string): string {
  return ref.replace(/^#+/, "").trim();
}

async function findOrderForPostExRef(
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

async function createOrderForPortalShipment(
  admin: SupabaseClient,
  remote: PostExOrderStatus,
): Promise<{ id: string; status: OrderStatus } | { error: string }> {
  const { data: orderNumber, error: rpcError } = await admin.rpc<string>("generate_order_number");
  if (rpcError || !orderNumber) {
    return { error: rpcError?.message ?? "generate_order_number returned no value" };
  }

  const shipmentStatus = remote.status;
  const orderStatus: OrderStatus =
    shipmentStatus === "cancelled"
      ? "cancelled"
      : shipmentStatus === "delivered"
        ? "delivered"
        : shipmentStatus === "returned"
          ? "returned"
          : shipmentStatus === "in_transit" || shipmentStatus === "out_for_delivery"
            ? shipmentStatus
            : "booked";

  const cod = remote.codAmount ?? 0;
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
      shipping_name: remote.customerName ?? "PostEx portal",
      shipping_phone: remote.customerPhone ?? null,
      shipping_address: remote.deliveryAddress ?? null,
      shipping_city: remote.cityName ?? null,
    })
    .select("id, status")
    .maybeSingle<{ id: string; status: OrderStatus }>();
  if (error || !data) return { error: error?.message ?? "order insert failed" };

  await admin.from("order_timeline").insert({
    order_id: data.id,
    event: "postex_portal_order_imported",
    detail: {
      tracking_number: remote.trackingNumber,
      order_ref: remote.orderRefNumber,
      status_raw: remote.statusRaw,
    },
    actor: "system:postex-reconcile",
  });

  return data;
}

async function importPostExRemoteShipment(
  db: SupabaseClient,
  remote: PostExOrderStatus,
  actor: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let order = remote.orderRefNumber ? await findOrderForPostExRef(db, remote.orderRefNumber) : null;
  if (!order) {
    const created = await createOrderForPortalShipment(db, remote);
    if ("error" in created) return { ok: false, error: created.error };
    order = created;
  }

  const { error: insertError } = await db.from("shipments").insert({
    order_id: order.id,
    courier: "postex",
    cn_number: remote.trackingNumber,
    cod_amount: remote.codAmount ?? null,
    pieces: 1,
    status: remote.status,
    status_raw: remote.statusRaw || remote.status,
    ...(remote.status === "delivered" && courierTimestamp(remote.deliveryDate) ? { delivered_at: courierTimestamp(remote.deliveryDate) } : {}),
    last_polled_at: new Date().toISOString(),
  });
  if (insertError) return { ok: false, error: insertError.message };

  await db.from("order_timeline").insert({
    order_id: order.id,
    event: "shipment_booked",
    detail: {
      courier: "postex",
      cn_number: remote.trackingNumber,
      source: "postex_portal_import",
      status_raw: remote.statusRaw,
    },
    actor,
  });
  return { ok: true };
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
  remote: PostExOrderStatus,
  actor: string,
  onReleaseCommittedHold?: (orderId: string) => Promise<void>,
  onOrderStatusApplied?: (orderId: string, targetOrderStatus: OrderStatus) => Promise<void>,
): Promise<boolean> {
  if (remote.statusKnown === false) {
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
    // Record the transition, so the courier page's journey builds itself over
    // time instead of staying empty until someone hits "Refresh tracking".
    // `deliveryDate` is the courier's own timestamp where it gives one and is
    // preferred over our observation time, which is only ever "when the poll
    // happened to run".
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
      courier: "postex",
      cn_number: shipment.cn_number,
      status: remote.status,
      status_raw: remote.statusRaw,
      source: "postex_reconcile",
    },
    actor,
  });
  return true;
}

/**
 * Pulls PostEx order logs for a date range, imports portal-only CNs into
 * `shipments` (and stub orders when needed), and updates statuses — including
 * merchant-portal cancellations ("Un-Assigned By Me").
 */
export async function reconcilePostExPortalShipments(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  client: PostExClient,
  opts: {
    fromDate: string;
    toDate: string;
    actor: string;
    onReleaseCommittedHold?: (orderId: string) => Promise<void>;
    onOrderStatusApplied?: (orderId: string, targetOrderStatus: OrderStatus) => Promise<void>;
  },
): Promise<PostExReconcileOutcome> {
  const db = admin;
  const remoteOrders = await client.listOrders(opts.fromDate, opts.toDate);
  const trackingNumbers = remoteOrders.map((o) => o.trackingNumber).filter(Boolean);
  if (trackingNumbers.length === 0) {
    return { courier: "postex", scanned: 0, updated: 0, imported: 0 };
  }

  const { data: existingRows, error: loadError } = await db
    .from("shipments")
    .select("id, order_id, cn_number, status, status_raw, delivered_at, returned_at, tracking_history")
    .eq("courier", "postex")
    .in("cn_number", trackingNumbers);
  if (loadError) {
    return { courier: "postex", scanned: 0, updated: 0, imported: 0, error: loadError.message };
  }

  const byCn = new Map(
    (existingRows ?? []).map((s) => [s.cn_number as string, s as { id: string; order_id: string; cn_number: string | null; status: ShipmentStatus }]),
  );

  let updated = 0;
  let imported = 0;
  let importFailed = 0;
  let unrecognized = 0;
  const importErrors: string[] = [];

  for (const remote of remoteOrders) {
    if (remote.statusKnown === false) unrecognized += 1;
    const existing = byCn.get(remote.trackingNumber);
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

    if (remote.statusKnown === false) {
      importFailed += 1;
      if (importErrors.length < 5) importErrors.push(`${remote.trackingNumber}: unrecognized courier status`);
      continue;
    }
    const result = await importPostExRemoteShipment(db, remote, opts.actor);
    if (result.ok) {
      imported += 1;
      continue;
    }
    importFailed += 1;
    if (importErrors.length < 5) {
      importErrors.push(`${remote.trackingNumber}: ${result.error}`);
    }
  }

  return {
    courier: "postex",
    scanned: remoteOrders.length,
    updated,
    imported,
    ...(unrecognized ? { error: `${unrecognized} courier status(es) could not be recognized; check the raw tracking status.` } : {}),
    ...(importFailed > 0 ? { importFailed, importErrors } : {}),
  };
}

/** Import or refresh one CN after a webhook when no local row exists yet. */
export async function reconcileSinglePostExTracking(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  client: PostExClient,
  trackingNumber: string,
  actor: string,
  onReleaseCommittedHold?: (orderId: string) => Promise<void>,
  onOrderStatusApplied?: (orderId: string, targetOrderStatus: OrderStatus) => Promise<void>,
): Promise<void> {
  const db = admin;
  const toDate = new Date().toISOString().slice(0, 10);
  const fromDate = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const remoteOrders = await client.listOrders(fromDate, toDate);
  const remote = remoteOrders.find((o) => o.trackingNumber === trackingNumber);

  const { data: existing } = await db
    .from("shipments")
    .select("id, order_id, cn_number, status, status_raw, delivered_at, returned_at, tracking_history")
    .eq("courier", "postex")
    .eq("cn_number", trackingNumber)
    .maybeSingle<{ id: string; order_id: string; cn_number: string | null; status: ShipmentStatus }>();

  if (remote) {
    if (existing) {
      await applyShipmentStatusChange(db, existing, remote, actor, onReleaseCommittedHold, onOrderStatusApplied);
      return;
    }
    if (remote.statusKnown !== false) await importPostExRemoteShipment(db, remote, actor);
    return;
  }

  const history = await client.track(trackingNumber);
  const last = history.at(-1);
  const statusRaw = last?.statusRaw ?? "";
  const status = last?.status ?? "booked";
  const stub: PostExOrderStatus = {
    trackingNumber,
    orderRefNumber: "",
    status,
    statusKnown: last?.statusKnown ?? false,
    statusRaw,
    deliveryDate: null,
  };

  if (existing) {
    await applyShipmentStatusChange(db, existing, stub, actor, onReleaseCommittedHold, onOrderStatusApplied);
    return;
  }

  if (stub.statusKnown !== false) await importPostExRemoteShipment(db, stub, actor);
}
