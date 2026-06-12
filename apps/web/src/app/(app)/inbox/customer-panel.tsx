"use client";

import * as React from "react";
import Link from "next/link";
import { ORDER_CHANNEL_LABELS, ORDER_STATUS_LABELS, type OrderChannel, type OrderStatus } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import type { ConversationDetail, RecentOrder } from "./types";

interface MessagesResponse {
  conversation: ConversationDetail;
  recent_orders: RecentOrder[];
}

export function CustomerPanel({ conversationId, canSend }: { conversationId: string; canSend: boolean }) {
  const [detail, setDetail] = React.useState<ConversationDetail | null>(null);
  const [recentOrders, setRecentOrders] = React.useState<RecentOrder[]>([]);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/conversations/${conversationId}/messages`)
      .then((res) => res.json() as Promise<MessagesResponse>)
      .then((data) => {
        if (cancelled) return;
        setDetail(data.conversation);
        setRecentOrders(data.recent_orders ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  if (loading) {
    return <p className="p-4 text-center text-sm text-muted-foreground">Loading…</p>;
  }

  const customer = detail?.customers;

  return (
    <div className="space-y-4 p-4">
      <div>
        <h3 className="text-sm font-semibold">Customer</h3>
        {customer ? (
          <div className="mt-1 space-y-0.5 text-sm">
            <p className="font-medium">{customer.full_name || "Unnamed"}</p>
            <p className="text-muted-foreground">{customer.phone}</p>
            <Link href={`/customers/${customer.id}`} className="text-primary underline-offset-4 hover:underline">
              View customer profile
            </Link>
          </div>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">No linked customer.</p>
        )}
      </div>

      <div>
        <h3 className="text-sm font-semibold">Recent orders</h3>
        {recentOrders.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No orders yet.</p>
        ) : (
          <div className="mt-1 space-y-2">
            {recentOrders.map((order) => (
              <Link
                key={order.id}
                href={`/orders/${order.id}`}
                className="block rounded-md border p-2 text-sm transition-colors hover:bg-accent"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">{order.order_number}</span>
                  <Badge variant="outline">{ORDER_STATUS_LABELS[order.status as OrderStatus] ?? order.status}</Badge>
                </div>
                <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                  <span>{ORDER_CHANNEL_LABELS[order.channel as OrderChannel] ?? order.channel}</span>
                  <span>Rs {Number(order.total).toLocaleString("en-PK")}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {canSend && customer ? (
        <div>
          <h3 className="text-sm font-semibold">Quick actions</h3>
          <div className="mt-1 flex flex-col gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link href="/orders/new">Create order</Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/customers/${customer.id}`}>Edit notes &amp; tags</Link>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
