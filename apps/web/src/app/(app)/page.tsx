import Link from "next/link";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";

import { OrdersRevenueChart, SpendRevenueChart, StatusFunnelChart } from "./dashboard-charts";
import { buildDailySeries, buildFunnel, buildSpendRevenue, formatCurrency, resolveDateRange } from "./dashboard-data";
import { DashboardRangeSelector, type DashboardRange } from "./dashboard-range";
import { STATUS_BADGE_CLASS } from "./orders/orders-table";

export const metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

const PENDING_CONFIRMATION_STATUSES = ["new", "confirming"];
const IN_TRANSIT_STATUSES = ["booked", "in_transit", "out_for_delivery"];
const DEFAULT_REORDER_POINT = 10;

interface DashboardPageProps {
  searchParams?: { range?: string; from?: string; to?: string };
}

/** Single-screen business pulse (spec 6.1). */
export default async function DashboardPage({ searchParams = {} }: DashboardPageProps) {
  const range: DashboardRange =
    searchParams.range === "today" || searchParams.range === "30d" || searchParams.range === "custom"
      ? searchParams.range
      : "7d";
  const { fromISO, toISO, fromDate, toDate } = resolveDateRange(range, searchParams.from, searchParams.to);

  const supabase = createClient();
  const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

  const [
    { data: rangeOrders },
    { data: deliveredShipments },
    { data: adInsights },
    { count: pendingConfirmationCount },
    { count: inTransitCount },
    { data: staleOrders },
    { data: failedAttempts },
    { data: inventoryLevels },
    { data: variants },
    { data: products },
    { data: unreadConversations },
    { data: unsettledShipments },
  ] = await Promise.all([
    supabase
      .from("orders")
      .select("id, status, total, created_at")
      .gte("created_at", fromISO)
      .lt("created_at", toISO),
    supabase
      .from("shipments")
      .select("order_id, cod_amount, delivered_at, courier")
      .eq("status", "delivered")
      .gte("delivered_at", fromISO)
      .lt("delivered_at", toISO),
    supabase
      .from("ad_insights_daily")
      .select("date, spend")
      .eq("level", "campaign")
      .gte("date", fromDate)
      .lte("date", toDate),
    supabase.from("orders").select("id", { count: "exact", head: true }).in("status", PENDING_CONFIRMATION_STATUSES),
    supabase.from("orders").select("id", { count: "exact", head: true }).in("status", IN_TRANSIT_STATUSES),
    supabase
      .from("orders")
      .select("id, order_number, shipping_name, created_at, status")
      .in("status", PENDING_CONFIRMATION_STATUSES)
      .lt("created_at", twelveHoursAgo)
      .order("created_at", { ascending: true })
      .limit(10),
    supabase
      .from("shipments")
      .select("order_id, courier, cn_number, updated_at, orders(order_number, shipping_name, shipping_city)")
      .eq("status", "failed_attempt")
      .order("updated_at", { ascending: false })
      .limit(10),
    supabase.from("inventory_levels").select("variant_id, available, reorder_point"),
    supabase.from("variants").select("id, product_id, sku, option1, option2"),
    supabase.from("products").select("id, title"),
    supabase
      .from("conversations")
      .select("id, channel, last_message_at, last_message_preview, unread_count, customers(full_name)")
      .gt("unread_count", 0)
      .order("last_message_at", { ascending: false })
      .limit(10),
    supabase.from("shipments").select("courier, cod_amount").eq("status", "delivered").eq("cod_settled", false),
  ]);

  const orders = rangeOrders ?? [];
  const totalOrders = orders.length;
  const deliveredCount = orders.filter((o) => o.status === "delivered").length;
  const returnedCount = orders.filter((o) => ["returning", "returned", "refunded"].includes(o.status)).length;
  const deliveredPct = totalOrders > 0 ? (deliveredCount / totalOrders) * 100 : 0;
  const returnPct = totalOrders > 0 ? (returnedCount / totalOrders) * 100 : 0;

  const revenueDelivered = (deliveredShipments ?? []).reduce((sum, s) => sum + (s.cod_amount ?? 0), 0);
  const adSpend = (adInsights ?? []).reduce((sum, row) => sum + (row.spend ?? 0), 0);
  const trueRoas = adSpend > 0 ? revenueDelivered / adSpend : null;

  const dailySeries = buildDailySeries(orders);
  const funnel = buildFunnel(orders);
  const spendRevenue = buildSpendRevenue(adInsights ?? [], deliveredShipments ?? []);

  const productById = new Map((products ?? []).map((p) => [p.id, p]));
  const variantById = new Map((variants ?? []).map((v) => [v.id, v]));
  const lowStock = (inventoryLevels ?? [])
    .filter((level) => level.available <= (level.reorder_point ?? DEFAULT_REORDER_POINT))
    .map((level) => {
      const variant = variantById.get(level.variant_id);
      const product = variant ? productById.get(variant.product_id) : undefined;
      return {
        variantId: level.variant_id,
        productTitle: product?.title ?? "Unknown product",
        variantLabel: [variant?.option1, variant?.option2].filter(Boolean).join(" / ") || variant?.sku || "",
        available: level.available,
        reorderPoint: level.reorder_point ?? DEFAULT_REORDER_POINT,
      };
    })
    .sort((a, b) => a.available - b.available)
    .slice(0, 10);

  const unsettledByCourier = new Map<string, number>();
  for (const shipment of unsettledShipments ?? []) {
    unsettledByCourier.set(shipment.courier, (unsettledByCourier.get(shipment.courier) ?? 0) + (shipment.cod_amount ?? 0));
  }

  const kpis: { label: string; value: string }[] = [
    { label: "Revenue (delivered)", value: formatCurrency(revenueDelivered) },
    { label: "Orders", value: totalOrders.toLocaleString("en-PK") },
    { label: "Pending Confirmations", value: (pendingConfirmationCount ?? 0).toLocaleString("en-PK") },
    { label: "In Transit", value: (inTransitCount ?? 0).toLocaleString("en-PK") },
    { label: "Delivered %", value: `${deliveredPct.toFixed(1)}%` },
    { label: "Return %", value: `${returnPct.toFixed(1)}%` },
    { label: "Ad Spend", value: formatCurrency(adSpend) },
    { label: "True ROAS", value: trueRoas === null ? "—" : trueRoas.toFixed(2) },
  ];

  return (
    <div className="animate-fade-in space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader title="Dashboard" description="Overview of orders, revenue, ads and fulfilment." />
        <DashboardRangeSelector range={range} from={fromDate} to={toDate} />
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <Card key={kpi.label} className="stat-card">
            <CardHeader className="pb-2">
              <CardDescription className="text-xs font-medium uppercase tracking-wide">
                {kpi.label}
              </CardDescription>
              <CardTitle className="text-2xl text-foreground">{kpi.value}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="hover-lift">
          <CardHeader>
            <CardTitle className="text-base">Orders & revenue by day</CardTitle>
          </CardHeader>
          <CardContent>
            <OrdersRevenueChart data={dailySeries} />
          </CardContent>
        </Card>
        <Card className="hover-lift">
          <CardHeader>
            <CardTitle className="text-base">Order status funnel</CardTitle>
          </CardHeader>
          <CardContent>
            <StatusFunnelChart data={funnel} />
          </CardContent>
        </Card>
        <Card className="hover-lift">
          <CardHeader>
            <CardTitle className="text-base">Spend vs delivered revenue</CardTitle>
          </CardHeader>
          <CardContent>
            <SpendRevenueChart data={spendRevenue} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <ActionListCard title="Awaiting confirmation > 12h" emptyLabel="Nothing overdue.">
          {(staleOrders ?? []).map((order) => (
            <ActionListItem
              key={order.id}
              href={`/orders/${order.id}`}
              primary={order.order_number ?? order.id}
              secondary={order.shipping_name ?? "—"}
              badge={<Badge variant="destructive">{ORDER_AGE_LABEL(order.created_at)}</Badge>}
            />
          ))}
        </ActionListCard>

        <ActionListCard title="Failed delivery attempts" emptyLabel="No failed attempts.">
          {(failedAttempts ?? []).map((shipment) => {
            const order = Array.isArray(shipment.orders) ? shipment.orders[0] : shipment.orders;
            return (
              <ActionListItem
                key={shipment.order_id}
                href={`/orders/${shipment.order_id}`}
                primary={order?.order_number ?? shipment.order_id}
                secondary={`${order?.shipping_name ?? "—"} · ${order?.shipping_city ?? "—"}`}
                badge={<Badge className={STATUS_BADGE_CLASS.failed_attempt}>{shipment.courier}</Badge>}
              />
            );
          })}
        </ActionListCard>

        <ActionListCard title="Low-stock variants" emptyLabel="All stock above reorder point.">
          {lowStock.map((item) => (
            <ActionListItem
              key={item.variantId}
              href="/inventory"
              primary={item.productTitle}
              secondary={item.variantLabel}
              badge={
                <Badge variant="destructive">
                  {item.available} / {item.reorderPoint}
                </Badge>
              }
            />
          ))}
        </ActionListCard>

        <ActionListCard title="Unread conversations" emptyLabel="Inbox is clear.">
          {(unreadConversations ?? []).map((conversation) => {
            const customer = Array.isArray(conversation.customers) ? conversation.customers[0] : conversation.customers;
            return (
              <ActionListItem
                key={conversation.id}
                href="/inbox"
                primary={customer?.full_name ?? "Unknown customer"}
                secondary={conversation.last_message_preview ?? conversation.channel}
                badge={<Badge variant="secondary">{conversation.unread_count}</Badge>}
              />
            );
          })}
        </ActionListCard>

        <ActionListCard title="Unsettled COD per courier" emptyLabel="No unsettled COD.">
          {Array.from(unsettledByCourier.entries()).map(([courier, total]) => (
            <ActionListItem key={courier} href="/courier" primary={courier} secondary="Awaiting settlement" badge={<Badge variant="secondary">{formatCurrency(total)}</Badge>} />
          ))}
        </ActionListCard>
      </div>
    </div>
  );
}

function ORDER_AGE_LABEL(createdAt: string): string {
  const hours = Math.floor((Date.now() - new Date(createdAt).getTime()) / (60 * 60 * 1000));
  return `${hours}h`;
}

function ActionListCard({ title, emptyLabel, children }: { title: string; emptyLabel: string; children: ReactNode }) {
  const items = Array.isArray(children) ? children : [children];
  const isEmpty = items.flat().filter(Boolean).length === 0;
  return (
    <Card className="hover-lift">
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {isEmpty ? <p className="text-sm text-muted-foreground">{emptyLabel}</p> : <ul className="space-y-2">{children}</ul>}
      </CardContent>
    </Card>
  );
}

function ActionListItem({
  href,
  primary,
  secondary,
  badge,
}: {
  href: string;
  primary: string;
  secondary: string;
  badge: ReactNode;
}) {
  return (
    <li>
      <Link
        href={href}
        className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm transition-all hover:translate-x-0.5 hover:border-primary hover:bg-accent hover:shadow-[0_4px_12px_rgba(37,99,235,0.12)]"
      >
        <div className="min-w-0">
          <p className="truncate font-medium">{primary}</p>
          <p className="truncate text-xs text-muted-foreground">{secondary}</p>
        </div>
        {badge}
      </Link>
    </li>
  );
}
