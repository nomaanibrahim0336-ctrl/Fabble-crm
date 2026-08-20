"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ORDER_CHANNEL_LABELS, ORDER_STATUS_LABELS, type OrderChannel, type OrderStatus } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCurrency, formatDate, formatPhone } from "@/lib/format";
import { postJson } from "@/lib/http";

import { STATUS_BADGE_CLASS } from "../orders-table";

export interface DeletedOrderRow {
  id: string;
  order_number: string | null;
  status: OrderStatus;
  channel: OrderChannel | null;
  payment_method: string | null;
  payment_status: string;
  total: number | null;
  shipping_name: string | null;
  shipping_phone: string | null;
  shipping_city: string | null;
  created_at: string;
  deleted_at: string;
}

/** Local date the purge job will remove this row, `deletedAt + retentionDays`. */
function purgeDate(deletedAt: string, retentionDays: number): Date {
  return new Date(new Date(deletedAt).getTime() + retentionDays * 24 * 60 * 60 * 1000);
}

function purgeCountdown(deletedAt: string, retentionDays: number): string {
  const msLeft = purgeDate(deletedAt, retentionDays).getTime() - Date.now();
  const daysLeft = Math.ceil(msLeft / (24 * 60 * 60 * 1000));
  if (daysLeft <= 0) return "Purging soon";
  return `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`;
}

export function DeletedOrdersTable({
  orders,
  retentionDays,
}: {
  orders: DeletedOrderRow[];
  retentionDays: number;
}) {
  const router = useRouter();
  const [pending, setPending] = React.useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = React.useState<DeletedOrderRow | null>(null);

  async function restore(order: DeletedOrderRow) {
    setPending(order.id);
    const result = await postJson(`/api/orders/${order.id}/restore`, "POST");
    setPending(null);
    if (!result.ok) {
      toast.error(result.error ?? "Something went wrong.");
      return;
    }
    toast.success(`${order.order_number ?? "Order"} restored.`);
    router.refresh();
  }

  async function confirmPurge() {
    if (!purgeTarget) return;
    setPending(purgeTarget.id);
    const result = await postJson(`/api/orders/${purgeTarget.id}/purge`, "DELETE");
    setPending(null);
    setPurgeTarget(null);
    if (!result.ok) {
      toast.error(result.error ?? "Something went wrong.");
      return;
    }
    toast.success(`${purgeTarget.order_number ?? "Order"} permanently deleted.`);
    router.refresh();
  }

  if (orders.length === 0) {
    return (
      <EmptyState
        icon={Trash2}
        title="No deleted orders"
        description="Orders you delete from the main list show up here until they're restored or automatically purged."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>City</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Deleted</TableHead>
              <TableHead>Purge</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {orders.map((order) => (
              <TableRow key={order.id}>
                <TableCell className="font-medium">
                  <Link href={`/orders/${order.id}`} className="hover:underline">
                    {order.order_number ?? order.id.slice(0, 8)}
                  </Link>
                </TableCell>
                <TableCell>
                  <div>{order.shipping_name ?? "—"}</div>
                  <div className="text-xs text-muted-foreground">{formatPhone(order.shipping_phone)}</div>
                </TableCell>
                <TableCell>{order.shipping_city ?? "—"}</TableCell>
                <TableCell>
                  <Badge className={STATUS_BADGE_CLASS[order.status]}>{ORDER_STATUS_LABELS[order.status]}</Badge>
                  {order.channel && (
                    <div className="mt-1 text-xs text-muted-foreground">{ORDER_CHANNEL_LABELS[order.channel]}</div>
                  )}
                </TableCell>
                <TableCell className="text-right">{formatCurrency(order.total)}</TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {formatDate(order.deleted_at, "datetime")}
                </TableCell>
                <TableCell className="text-sm">
                  <span title={purgeDate(order.deleted_at, retentionDays).toLocaleString()}>
                    {purgeCountdown(order.deleted_at, retentionDays)}
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pending === order.id}
                      onClick={() => restore(order)}
                    >
                      Restore
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={pending === order.id}
                      onClick={() => setPurgeTarget(order)}
                    >
                      Delete permanently
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <Dialog open={purgeTarget !== null} onOpenChange={(open) => !pending && !open && setPurgeTarget(null)}>
        {purgeTarget && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete permanently</DialogTitle>
              <DialogDescription>
                Permanently remove {purgeTarget.order_number ?? "this order"} and its shipment/COD records right
                now, skipping the {retentionDays}-day recovery window? This can&apos;t be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPurgeTarget(null)} disabled={!!pending}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" disabled={!!pending} onClick={confirmPurge}>
                {pending === purgeTarget.id ? "Deleting…" : "Delete permanently"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
