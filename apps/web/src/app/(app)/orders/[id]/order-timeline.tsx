import { History } from "lucide-react";
import {
  ORDER_STATUS_LABELS,
  SHIPMENT_STATUS_LABELS,
  type OrderStatus,
  type ShipmentStatus,
} from "@fabble/shared";

import { EmptyState } from "@/components/ui/empty-state";

export interface TimelineEvent {
  id: string;
  event: string;
  detail: Record<string, unknown> | null;
  actor: string | null;
  created_at: string;
}

/**
 * Human-readable title per event. Anything missing here used to fall through
 * to the raw column value (`shipment_booked`, `postex_portal_order_imported`),
 * so this covers every event actually written to `order_timeline` — grep for
 * `event: "` across apps/ and packages/ before adding a new one.
 */
const EVENT_LABELS: Record<string, string> = {
  order_created: "Order created",
  order_edited: "Order edited",
  order_deleted: "Order deleted",
  order_restored: "Order restored",
  status_changed: "Status changed",
  note_added: "Note added",
  refund_recorded: "Refund recorded",
  whatsapp_sent: "WhatsApp message sent",
  courier_update: "Courier update",
  courier_advice_submitted: "Courier advice submitted",
  shipment_booked: "Courier booked",
  shipment_status_changed: "Courier status updated",
  shipment_cancelled: "Shipment cancelled",
  shipment_updated: "Shipment details updated",
  shipment_deleted: "Shipment removed",
  fulfillment_updated: "Fulfillment updated",
  postex_portal_order_imported: "Imported from PostEx portal",
  leopards_portal_order_imported: "Imported from Leopards portal",
  booking_reconciliation_orphan_detected: "Booking mismatch detected",
  booking_reconciliation_recovered: "Booking mismatch resolved",
  automation_trigger_enqueue_failed: "Automation could not be queued",
};

// A Map, not an object literal: the lookup key comes from a JSONB `detail`
// column, and indexing a plain object with it is the shape
// `security/detect-object-injection` flags.
const COURIER_LABELS = new Map<string, string>([
  ["leopards", "Leopards"],
  ["postex", "PostEx"],
  ["tcs", "TCS"],
  ["trax", "Trax"],
]);

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function courierLabel(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  return COURIER_LABELS.get(raw) ?? raw;
}

function orderStatusLabel(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  return ORDER_STATUS_LABELS[raw as OrderStatus] ?? raw;
}

function shipmentStatusLabel(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  return SHIPMENT_STATUS_LABELS[raw as ShipmentStatus] ?? raw;
}

/** "a · b · c", skipping anything empty, so no stray separators appear. */
function join(parts: (string | null | undefined)[]): string {
  return parts.filter((p): p is string => Boolean(p)).join(" · ");
}

/**
 * Last-resort rendering for an event this file does not know about.
 *
 * Previously this was `JSON.stringify(detail)`, which put a wall of braces
 * and quoted keys straight into the UI — the reason a plain courier booking
 * read as `{"source":"postex_portal_import","courier":"postex",...}`. Keys
 * are unquoted and underscores become spaces, so a new event type degrades
 * to something legible rather than something raw.
 */
function describeUnknown(detail: Record<string, unknown>): string {
  return Object.entries(detail)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([key, value]) => `${key.replace(/_/g, " ")}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`)
    .join(" · ");
}

function describe(event: TimelineEvent): string {
  const detail = event.detail ?? {};

  switch (event.event) {
    case "order_created": {
      const channel = str(detail.channel);
      if (!channel) return "";
      return channel === "manual" ? "Entered manually" : `From ${channel}`;
    }
    case "order_edited":
      return detail.items_changed === true ? "Items changed" : "";
    case "order_deleted":
      return "";
    case "status_changed": {
      const from = orderStatusLabel(detail.from) ?? "?";
      const to = orderStatusLabel(detail.to) ?? "?";
      const reason = str(detail.reason);
      return `${from} → ${to}${reason ? ` — ${reason}` : ""}`;
    }
    case "note_added":
      return str(detail.note) ?? "";
    case "refund_recorded": {
      const prev = typeof detail.previous_refund === "number" ? detail.previous_refund : null;
      const next = typeof detail.new_refund === "number" ? detail.new_refund : null;
      const reason = str(detail.reason);
      if (next === null) return "";
      const change = prev !== null && prev !== next ? ` (was ${prev.toFixed(2)})` : "";
      return `Total refunded set to ${next.toFixed(2)}${change}${reason ? ` — ${reason}` : ""}`;
    }

    case "shipment_booked":
    case "shipment_cancelled":
    case "shipment_deleted": {
      const cn = str(detail.cn_number);
      return join([courierLabel(detail.courier), cn ? `CN ${cn}` : null]);
    }
    case "shipment_status_changed": {
      const cn = str(detail.cn_number);
      const status = shipmentStatusLabel(detail.status);
      const raw = str(detail.status_raw);
      // Show the courier's own wording only when it adds something beyond the
      // status we mapped it to — otherwise it reads as "Delivered (Delivered)".
      const rawSuffix = raw && raw.toLowerCase() !== (status ?? "").toLowerCase() ? `(${raw})` : null;
      return join([courierLabel(detail.courier), status, rawSuffix, cn ? `CN ${cn}` : null]);
    }
    case "shipment_updated": {
      const fields = Array.isArray(detail.fields)
        ? detail.fields.filter((f): f is string => typeof f === "string")
        : [];
      return fields.length > 0 ? `Changed ${fields.map((f) => f.replace(/_/g, " ")).join(", ")}` : "";
    }
    case "courier_advice_submitted": {
      const cn = str(detail.cn_number);
      return join([
        courierLabel(detail.courier),
        shipmentStatusLabel(detail.status),
        cn ? `CN ${cn}` : null,
        str(detail.remarks),
      ]);
    }
    case "fulfillment_updated": {
      const company = str(detail.tracking_company);
      const tracking = str(detail.tracking_number);
      return join([str(detail.status), join([company, tracking].filter(Boolean)) || null]);
    }

    case "postex_portal_order_imported":
    case "leopards_portal_order_imported": {
      const tracking = str(detail.tracking_number);
      return tracking ? `CN ${tracking}` : "";
    }

    default:
      return Object.keys(detail).length > 0 ? describeUnknown(detail) : "";
  }
}

/**
 * `actor` is stored as an opaque tag — `user:<uuid>`, `system:<job>`, or
 * `webhook`. Rendering it verbatim showed a bare UUID, which tells a human
 * nothing. Named people are resolved via `actorNames`; the rest map to the
 * system that did the work.
 */
function describeActor(actor: string, actorNames: Map<string, string>): string {
  if (actor.startsWith("user:")) {
    const id = actor.slice("user:".length);
    return actorNames.get(id) ?? "A team member";
  }
  if (actor.startsWith("system:")) {
    const job = actor.slice("system:".length);
    if (job.includes("postex")) return "PostEx sync";
    if (job.includes("leopards")) return "Leopards sync";
    return `${job.replace(/[-_]/g, " ")} (automatic)`;
  }
  if (actor === "webhook") return "Webhook";
  return actor;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export function OrderTimeline({
  events,
  actorNames = new Map(),
}: {
  events: TimelineEvent[];
  /** Profile id → display name, for turning `user:<uuid>` into a person. */
  actorNames?: Map<string, string>;
}) {
  if (events.length === 0) {
    return <EmptyState icon={History} title="No activity yet" description="Status changes and updates will show up here." />;
  }

  return (
    <ul className="space-y-3">
      {events.map((event) => {
        const description = describe(event);
        return (
          <li key={event.id} className="flex flex-col gap-0.5 border-l-2 border-muted pl-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{EVENT_LABELS[event.event] ?? event.event.replace(/_/g, " ")}</span>
              <span className="text-xs text-muted-foreground">{formatDate(event.created_at)}</span>
            </div>
            {description && <p className="text-muted-foreground">{description}</p>}
            {event.actor && (
              <p className="text-xs text-muted-foreground">by {describeActor(event.actor, actorNames)}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
