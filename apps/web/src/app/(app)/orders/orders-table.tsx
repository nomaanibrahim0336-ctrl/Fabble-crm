"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ORDER_CHANNEL_LABELS,
  ORDER_CHANNELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  type OrderChannel,
  type OrderStatus,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export interface OrderRow {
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
}

const STATUS_BADGE_CLASS: Record<OrderStatus, string> = {
  new: "border-transparent bg-blue-100 text-blue-800",
  confirming: "border-transparent bg-amber-100 text-amber-800",
  confirmed: "border-transparent bg-emerald-100 text-emerald-800",
  packed: "border-transparent bg-indigo-100 text-indigo-800",
  booked: "border-transparent bg-purple-100 text-purple-800",
  in_transit: "border-transparent bg-sky-100 text-sky-800",
  out_for_delivery: "border-transparent bg-cyan-100 text-cyan-800",
  delivered: "border-transparent bg-green-100 text-green-800",
  failed_attempt: "border-transparent bg-orange-100 text-orange-800",
  returning: "border-transparent bg-orange-100 text-orange-800",
  returned: "border-transparent bg-red-100 text-red-800",
  cancelled: "border-transparent bg-muted text-muted-foreground",
  refunded: "border-transparent bg-muted text-muted-foreground",
};

function formatCurrency(value: number | null): string {
  if (value === null) return "—";
  return `Rs ${value.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export function OrdersTable({
  orders,
  total,
  page,
  pageSize,
  filters,
}: {
  orders: OrderRow[];
  total: number;
  page: number;
  pageSize: number;
  filters: { status?: OrderStatus; channel?: OrderChannel; q: string };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [search, setSearch] = React.useState(filters.q);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  function updateParams(updates: Record<string, string | undefined>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function onSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateParams({ q: search.trim() || undefined });
  }

  function goToPage(nextPage: number) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextPage > 1) params.set("page", String(nextPage));
    else params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <form onSubmit={onSearchSubmit} className="flex items-end gap-2">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="orders-search">
              Search
            </label>
            <Input
              id="orders-search"
              placeholder="Order #, name or phone"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-56"
            />
          </div>
          <Button type="submit" variant="outline" size="sm">
            Search
          </Button>
        </form>

        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="orders-status">
            Status
          </label>
          <Select
            id="orders-status"
            value={filters.status ?? ""}
            onChange={(e) => updateParams({ status: e.target.value || undefined })}
            className="w-48"
          >
            <option value="">All statuses</option>
            {ORDER_STATUSES.map((status) => (
              <option key={status} value={status}>
                {ORDER_STATUS_LABELS[status]}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="orders-channel">
            Channel
          </label>
          <Select
            id="orders-channel"
            value={filters.channel ?? ""}
            onChange={(e) => updateParams({ channel: e.target.value || undefined })}
            className="w-48"
          >
            <option value="">All channels</option>
            {ORDER_CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                {ORDER_CHANNEL_LABELS[channel]}
              </option>
            ))}
          </Select>
        </div>

        {(filters.status || filters.channel || filters.q) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch("");
              router.push(pathname);
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>City</TableHead>
              <TableHead>Channel</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-sm text-muted-foreground">
                  No orders found.
                </TableCell>
              </TableRow>
            ) : (
              orders.map((order) => (
                <TableRow key={order.id}>
                  <TableCell className="font-medium">
                    <Link href={`/orders/${order.id}`} className="hover:underline">
                      {order.order_number ?? order.id.slice(0, 8)}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div>{order.shipping_name ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">
                      {order.shipping_phone ?? ""}
                    </div>
                  </TableCell>
                  <TableCell>{order.shipping_city ?? "—"}</TableCell>
                  <TableCell>
                    {order.channel ? ORDER_CHANNEL_LABELS[order.channel] : "—"}
                  </TableCell>
                  <TableCell>
                    <Badge className={STATUS_BADGE_CLASS[order.status]}>
                      {ORDER_STATUS_LABELS[order.status]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {order.payment_status}
                  </TableCell>
                  <TableCell className="text-right">{formatCurrency(order.total)}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(order.created_at)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {total === 0
            ? "0 orders"
            : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
        </span>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => goToPage(page + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
