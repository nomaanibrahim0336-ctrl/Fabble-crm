"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  canTransitionOrderStatus,
  ORDER_CHANNEL_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  type OrderStatus,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { formatCurrency } from "@/lib/format";

import { STATUS_BADGE_CLASS, type OrderRow } from "./orders-table";

// Map lookup (rather than bracket-indexing ORDER_STATUS_LABELS with a
// runtime variable) so the toast message below doesn't trip
// security/detect-object-injection.
const ORDER_STATUS_LABEL_BY_STATUS = new Map(Object.entries(ORDER_STATUS_LABELS)) as Map<OrderStatus, string>;

export interface KanbanColumn {
  status: OrderStatus;
  orders: OrderRow[];
  total: number;
}

/**
 * Kanban view for the orders list (spec 6.2). Each column is a status;
 * dragging a card to another column attempts a status change via
 * `POST /api/orders/bulk/status` (single order), guarded client-side by
 * `canTransitionOrderStatus` so illegal drops are rejected before the
 * request is made. `booked` is excluded as a drop target since booking a
 * courier requires the order detail page's "Book courier" flow.
 */
export function OrdersKanban({ columns, canManage }: { columns: KanbanColumn[]; canManage: boolean }) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [dragStatus, setDragStatus] = React.useState<OrderStatus | null>(null);

  async function moveOrder(orderId: string, from: OrderStatus, to: OrderStatus) {
    if (from === to) return;
    if (to === "booked") {
      setError("Booking a courier must be done from the order detail page.");
      return;
    }
    if (!canTransitionOrderStatus(from, to)) {
      setError(`Order can't move from '${ORDER_STATUS_LABELS[from]}' to '${ORDER_STATUS_LABELS[to]}'.`);
      return;
    }

    let reason: string | undefined;
    if (to === "cancelled") {
      reason = window.prompt("Cancellation reason:")?.trim() ?? "";
      if (!reason) return;
    }

    setError(null);
    setPending(true);
    try {
      const response = await fetch("/api/orders/bulk/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_ids: [orderId], status: to, reason }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { results?: { ok: boolean; error?: string }[]; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      const failed = payload?.results?.find((r) => !r.ok);
      if (failed) {
        setError(failed.error ?? "Status change failed.");
        return;
      }
      toast.success(`Order moved to ${ORDER_STATUS_LABEL_BY_STATUS.get(to) ?? to}.`);
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-3 overflow-x-auto pb-2">
        {columns.map((column) => (
          <div
            key={column.status}
            className="flex w-64 flex-shrink-0 flex-col rounded-md border bg-muted/30"
            onDragOver={(e) => {
              if (canManage) e.preventDefault();
            }}
            onDragEnter={() => canManage && setDragStatus(column.status)}
            onDragLeave={() => setDragStatus((prev) => (prev === column.status ? null : prev))}
            onDrop={(e) => {
              if (!canManage) return;
              e.preventDefault();
              setDragStatus(null);
              const data = e.dataTransfer.getData("application/json");
              if (!data) return;
              const { orderId, status } = JSON.parse(data) as { orderId: string; status: OrderStatus };
              void moveOrder(orderId, status, column.status);
            }}
          >
            <div
              className={`flex items-center justify-between border-b px-3 py-2 ${
                dragStatus === column.status ? "bg-accent" : ""
              }`}
            >
              <span className="text-sm font-medium">{ORDER_STATUS_LABELS[column.status]}</span>
              <Badge className={STATUS_BADGE_CLASS[column.status]}>{column.total}</Badge>
            </div>
            <div className="flex-1 space-y-2 p-2">
              {column.orders.length === 0 ? (
                <p className="px-1 py-2 text-center text-xs text-muted-foreground">No orders</p>
              ) : (
                column.orders.map((order) => (
                  <Link
                    key={order.id}
                    href={`/orders/${order.id}`}
                    draggable={canManage && !pending}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        "application/json",
                        JSON.stringify({ orderId: order.id, status: order.status }),
                      );
                    }}
                    className="block rounded-md border bg-background p-2 text-sm shadow-sm transition hover:border-primary"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{order.order_number ?? order.id.slice(0, 8)}</span>
                      <span className="text-xs text-muted-foreground">{formatCurrency(order.total)}</span>
                    </div>
                    <div className="text-xs text-muted-foreground">{order.shipping_name ?? "—"}</div>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      <span>{order.shipping_city ?? "—"}</span>
                      <span>{order.channel ? ORDER_CHANNEL_LABELS[order.channel] : "—"}</span>
                    </div>
                  </Link>
                ))
              )}
              {column.total > column.orders.length && (
                <p className="px-1 py-1 text-center text-xs text-muted-foreground">
                  +{column.total - column.orders.length} more
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export const KANBAN_STATUSES = ORDER_STATUSES;
