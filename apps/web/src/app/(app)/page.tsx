import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import {
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  CaretRightIcon,
} from "@phosphor-icons/react/ssr";

import { Badge } from "@/components/ui/badge";
import { CartoonIcon, type CartoonIconName } from "@/components/ui/cartoon-icon";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DashboardBrandHeader } from "@/components/dashboard/dashboard-brand-header";
import { getCurrentProfile } from "@/lib/auth";
import { getBranding } from "@/lib/branding";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

import {
  KpiSparkline,
  OrdersChart,
  RevenueChart,
  SpendRevenueChart,
  StatusFunnelChart,
  MessageVolumeChart,
} from "./dashboard-charts-lazy";
import {
  buildDailySeries,
  buildDeliveredNetRevenueSeries,
  buildFunnel,
  buildPlacedChannelSeries,
  buildSpendRevenue,
  formatCurrency,
  generateInsights,
  inclusiveDaySpan,
  isMonthlyComparisonRange,
  resolveDateRange,
  resolvePreviousComparisonRange,
  resolveTrendGranularity,
  summarizeDeliveredSales,
  summarizePlacedChannelSales,
  deliveredOrderNetRevenue,
  normalizeNestedOrder,
} from "./dashboard-data";
import { DashboardInsightsStrip } from "./dashboard-insights";
import { CustomizableKpiGrid, type KpiCardEntry } from "./dashboard-kpi-grid";
import { DASHBOARD_KPI_TILE_CARD_CLASS } from "./dashboard-tile-grid";
import { DashboardTopFeaturedRow } from "./dashboard-top-featured-row";
import { loadDashboardPages } from "./dashboard-pagination";
import {
  CustomizablePerformanceGrid,
  type PerformanceCardEntry,
} from "./dashboard-performance-grid";
import { DashboardRangeSelector, type DashboardGranularity, type DashboardRange } from "./dashboard-range";
import { STATUS_BADGE_CLASS } from "./orders/orders-table";

export const metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

const PENDING_CONFIRMATION_STATUSES = ["new", "confirming"];
const IN_TRANSIT_STATUSES = ["booked", "in_transit", "out_for_delivery"];
const DEFAULT_REORDER_POINT = 10;

interface DashboardPageProps {
  searchParams?: { range?: string; from?: string; to?: string; granularity?: string };
}

const DASHBOARD_RANGES: DashboardRange[] = [
  "today",
  "yesterday",
  "7d",
  "30d",
  "90d",
  "mtd",
  "previousMonth",
  "last3Months",
  "last6Months",
  "last12Months",
  "ytd",
  "custom",
];

/**
 * Single-screen business pulse (spec 6.1). The page shell renders instantly
 * and streams in a skeleton while the (data-heavy) body resolves; keying the
 * boundary on the search params re-shows the skeleton when the range changes.
 */
export default function DashboardPage({ searchParams = {} }: DashboardPageProps) {
  return (
    <Suspense key={JSON.stringify(searchParams)} fallback={<DashboardSkeleton />}>
      <DashboardData searchParams={searchParams} />
    </Suspense>
  );
}

async function DashboardData({ searchParams = {} }: DashboardPageProps) {
  const range: DashboardRange = DASHBOARD_RANGES.includes(searchParams.range as DashboardRange)
    ? (searchParams.range as DashboardRange)
    : "7d";
  const resolvedRange = resolveDateRange(range, searchParams.from, searchParams.to);
  const { fromISO, toISO, fromDate, toDate } = resolvedRange;
  const requestedGranularity = searchParams.granularity as DashboardGranularity | undefined;
  const allowedGranularities: DashboardGranularity[] = ["hour", "day", "week", "month", "year"];
  const granularity: DashboardGranularity = resolveTrendGranularity(
    range,
    fromDate,
    toDate,
    allowedGranularities.includes(requestedGranularity!) ? requestedGranularity : undefined,
  );
  const trendHint =
    granularity === "hour"
      ? "Hourly points"
      : granularity === "day"
        ? `${inclusiveDaySpan(fromDate, toDate)} daily points`
        : granularity === "week"
          ? "Weekly points"
          : granularity === "month"
            ? isMonthlyComparisonRange(range)
              ? "Monthly compare · vs prior months"
              : "Monthly points"
            : "Yearly points";

  const previousComparison = resolvePreviousComparisonRange(range, resolvedRange);
  const {
    fromISO: prevFromISO,
    toISO: prevToISO,
    fromDate: prevFromDate,
    toDate: prevToDate,
    label: previousComparisonLabel,
  } = previousComparison;
  const trendPeriodHint =
    granularity === "month" && isMonthlyComparisonRange(range)
      ? `Compared to ${previousComparisonLabel.toLowerCase()}`
      : range === "mtd"
        ? "Compared to same days last month"
        : "Compared to previous period";
  const chartTrendDescription =
    granularity === "month"
      ? `Month-by-month · ${trendPeriodHint.toLowerCase()}`
      : `Day-by-day · ${trendPeriodHint.toLowerCase()}`;

  const supabase = createClient();
  const branding = await getBranding();
  const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

  const [
    auth,
    { data: rangeOrders, error: ordersError },
    { data: deliveredShipments, error: deliveredError },
    { data: adInsights, error: adInsightsError },
    { count: pendingConfirmationCount },
    { count: inTransitCount },
    { data: staleOrders },
    { data: failedAttempts },
    { data: inventoryLevels },
    { data: variants },
    { data: products },
    { data: unreadConversations },
    { data: rangeMessages },
    { count: openConversationCount },
    { count: unassignedConversationCount },
    { data: unsettledShipments },
    { data: prevOrders, error: prevOrdersError },
    { data: prevDeliveredShipments, error: prevDeliveredError },
    { data: prevAdInsights, error: prevAdInsightsError },
  ] = await Promise.all([
    getCurrentProfile(),
    loadDashboardPages((from, to) => supabase
      .from("orders")
      .select("id, status, total, subtotal, discount, refund_amount, channel, created_at")
      .is("deleted_at", null)
      .gte("created_at", fromISO)
      .lt("created_at", toISO).order("id").range(from, to)),
    loadDashboardPages((from, to) => supabase
      .from("shipments")
      .select(
        "order_id, cod_amount, delivered_at, courier, orders!inner(status, subtotal, discount, refund_amount, channel)",
      )
      .is("orders.deleted_at", null)
      .eq("status", "delivered")
      .gte("delivered_at", fromISO)
      .lt("delivered_at", toISO).order("id").range(from, to)),
    loadDashboardPages((from, to) => supabase
      .from("ad_insights_daily")
      .select("date, spend")
      .eq("level", "campaign")
      .gte("date", fromDate)
      .lte("date", toDate).order("id").range(from, to)),
    supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .is("deleted_at", null)
      .in("status", PENDING_CONFIRMATION_STATUSES),
    supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .is("deleted_at", null)
      .in("status", IN_TRANSIT_STATUSES),
    supabase
      .from("orders")
      .select("id, order_number, shipping_name, created_at, status")
      .is("deleted_at", null)
      .in("status", PENDING_CONFIRMATION_STATUSES)
      .lt("created_at", twelveHoursAgo)
      .order("created_at", { ascending: true })
      .limit(10),
    supabase
      .from("shipments")
      .select("order_id, courier, cn_number, updated_at, orders!inner(order_number, shipping_name, shipping_city)")
      .is("orders.deleted_at", null)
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
    supabase
      .from("messages")
      .select("direction, sent_at")
      .not("sent_at", "is", null)
      .gte("sent_at", fromISO)
      .lt("sent_at", toISO),
    supabase.from("conversations").select("id", { count: "exact", head: true }).in("status", ["open", "pending"]),
    supabase
      .from("conversations")
      .select("id", { count: "exact", head: true })
      .in("status", ["open", "pending"])
      .is("assigned_to", null),
    supabase.from("shipments").select("courier, cod_amount").eq("status", "delivered").eq("cod_settled", false),
    loadDashboardPages((from, to) => supabase
      .from("orders")
      .select("id, status, total, subtotal, discount, refund_amount, channel, created_at")
      .is("deleted_at", null)
      .gte("created_at", prevFromISO)
      .lt("created_at", prevToISO).order("id").range(from, to)),
    loadDashboardPages((from, to) => supabase
      .from("shipments")
      .select(
        "order_id, cod_amount, delivered_at, orders!inner(status, subtotal, discount, refund_amount, channel)",
      )
      .is("orders.deleted_at", null)
      .eq("status", "delivered")
      .gte("delivered_at", prevFromISO)
      .lt("delivered_at", prevToISO).order("id").range(from, to)),
    loadDashboardPages((from, to) => supabase
      .from("ad_insights_daily")
      .select("spend")
      .eq("level", "campaign")
      .gte("date", prevFromDate)
      .lte("date", prevToDate).order("id").range(from, to)),
  ]);

  // A failed query is not an empty result. Do not present fabricated zeroes
  // for the sales, delivery and advertising figures when a source is down.
  if (ordersError || deliveredError || adInsightsError || prevOrdersError || prevDeliveredError || prevAdInsightsError) {
    console.error("Dashboard data query failed", { ordersError, deliveredError, adInsightsError, prevOrdersError, prevDeliveredError, prevAdInsightsError });
    return (
      <div className="space-y-5">
        <DashboardBrandHeader appName={branding.appName} tagline={branding.tagline} logoUrl={branding.logoUrl} logoSizePx={branding.dashboardLogoSizePx} />
        <Card>
          <CardHeader>
            <CardTitle>Dashboard data is unavailable</CardTitle>
            <CardDescription>
              Sales, delivery or advertising data could not be loaded. Please refresh or check the connection in Settings.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const orders = rangeOrders ?? [];
  const prevOrdersArr = prevOrders ?? [];
  const totalOrders = orders.length;
  const deliveredCount = orders.filter((o) => o.status === "delivered").length;
  const returnedCount = orders.filter((o) => ["returning", "returned", "refunded"].includes(o.status)).length;
  const deliveredPct = totalOrders > 0 ? (deliveredCount / totalOrders) * 100 : 0;
  const returnPct = totalOrders > 0 ? (returnedCount / totalOrders) * 100 : 0;

  const deliveredShipmentRows = (deliveredShipments ?? []).map(normalizeNestedOrder);
  const prevDeliveredShipmentRows = (prevDeliveredShipments ?? []).map(normalizeNestedOrder);

  const deliveredSales = summarizeDeliveredSales(deliveredShipmentRows);
  const prevDeliveredSales = summarizeDeliveredSales(prevDeliveredShipmentRows);
  const shopifyPlaced = summarizePlacedChannelSales(orders, "shopify");
  const prevShopifyPlaced = summarizePlacedChannelSales(prevOrdersArr, "shopify");

  const revenueDelivered = deliveredSales.netRevenue;
  const adSpend = (adInsights ?? []).reduce((sum, row) => sum + (row.spend ?? 0), 0);
  const trueRoas = adSpend > 0 ? revenueDelivered / adSpend : null;

  const prevTotalOrders = prevOrdersArr.length;
  const prevRevenue = prevDeliveredSales.netRevenue;
  const prevAdSpend = (prevAdInsights ?? []).reduce((sum, row) => sum + (row.spend ?? 0), 0);
  const prevTrueRoas = prevAdSpend > 0 ? prevRevenue / prevAdSpend : null;

  const avgOrdersPerDay = totalOrders / inclusiveDaySpan(fromDate, toDate);
  const prevAvgOrdersPerDay = prevTotalOrders / inclusiveDaySpan(prevFromDate, prevToDate);

  const dailySeriesBase = buildDailySeries(orders, granularity, resolvedRange);
  const previousRange = { fromDate: prevFromDate, toDate: prevToDate };
  const previousOrdersSeries = buildDailySeries(prevOrdersArr, granularity, previousRange);
  const dailySeries = dailySeriesBase.map((point, index) => ({
    ...point,
    previousOrders: previousOrdersSeries[index]?.orders ?? 0,
  }));
  const deliveredRevenueBase = buildDeliveredNetRevenueSeries(
    deliveredShipmentRows,
    granularity,
    resolvedRange,
  );
  const previousRevenueSeries = buildDeliveredNetRevenueSeries(
    prevDeliveredShipmentRows,
    granularity,
    previousRange,
  );
  const deliveredRevenueSeries = deliveredRevenueBase.map((point, index) => ({
    ...point,
    previousRevenue: previousRevenueSeries[index]?.revenue ?? 0,
  }));
  const funnel = buildFunnel(orders);
  const spendRevenue = buildSpendRevenue(
    adInsights ?? [],
    deliveredShipmentRows
      .filter((s) => s.delivered_at && s.orders)
      .map((s) => ({
        delivered_at: s.delivered_at!,
        revenue: deliveredOrderNetRevenue(s.orders!),
      })),
    resolvedRange,
    granularity,
  );
  const messageByDate = new Map<string, { inbound: number; outbound: number }>();
  for (const message of rangeMessages ?? []) {
    if (!message.sent_at) continue;
    const date = new Date(new Date(message.sent_at).getTime() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const bucket = messageByDate.get(date) ?? { inbound: 0, outbound: 0 };
    if (message.direction === "inbound") bucket.inbound += 1;
    else bucket.outbound += 1;
    messageByDate.set(date, bucket);
  }
  const messageVolume = spendRevenue.map((point) => ({
    date: point.date,
    ...(messageByDate.get(point.date) ?? { inbound: 0, outbound: 0 }),
  }));

  const shopifyPlacedSeries = buildPlacedChannelSeries(orders, "shopify", granularity, resolvedRange);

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

  const deliveredAverageOrderValue =
    deliveredSales.orderCount > 0 ? revenueDelivered / deliveredSales.orderCount : 0;

  const kpis: Kpi[] = [
    // Sales — delivered = final cash; Shopify placed = reference
    {
      label: "Net sales (delivered)",
      value: formatCurrency(revenueDelivered),
      icon: "money-bag",
      href: "/orders?status=delivered",
      accent: "sales",
      scope: "Final sales",
      trend: computeTrend(revenueDelivered, prevRevenue, { goodWhenUp: true }),
      spark: deliveredRevenueSeries.map((point) => point.revenue),
    },
    {
      label: "Delivered discounts",
      value: formatCurrency(deliveredSales.discounts),
      icon: "coins",
      href: "/orders?status=delivered",
      accent: "sales",
      scope: "On delivered",
      trend: computeTrend(deliveredSales.discounts, prevDeliveredSales.discounts, { goodWhenUp: false }),
    },
    {
      label: "Shopify sales (placed)",
      value: formatCurrency(shopifyPlaced.grossSubtotal),
      icon: "chart",
      href: "/orders?channel=shopify",
      accent: "sales",
      scope: "Shopify ref",
      trend: computeTrend(shopifyPlaced.grossSubtotal, prevShopifyPlaced.grossSubtotal, { goodWhenUp: true }),
      spark: shopifyPlacedSeries.map((point) => point.revenue),
    },
    {
      label: "Orders",
      value: totalOrders.toLocaleString("en-PK"),
      icon: "cart",
      href: "/orders",
      accent: "sales",
      trend: computeTrend(totalOrders, prevTotalOrders, { goodWhenUp: true }),
      spark: dailySeries.map((point) => point.orders),
    },
    {
      label: "Avg orders/day",
      value: avgOrdersPerDay.toFixed(1),
      icon: "chart",
      href: "/orders",
      accent: "sales",
      scope: resolvedRange.label,
      trend: computeTrend(avgOrdersPerDay, prevAvgOrdersPerDay, { goodWhenUp: true }),
      spark: dailySeries.map((point) => point.orders),
    },
    {
      label: "Average order value",
      value: formatCurrency(deliveredAverageOrderValue),
      icon: "chart",
      href: "/orders?status=delivered",
      accent: "sales",
      scope: "Delivered",
      spark: deliveredRevenueSeries.map((point) =>
        point.orders > 0 ? point.revenue / point.orders : 0,
      ),
    },
    // Fulfilment
    {
      label: "Pending Confirmations",
      value: (pendingConfirmationCount ?? 0).toLocaleString("en-PK"),
      icon: "clock",
      href: "/orders?status=new",
      accent: "fulfillment",
      scope: "Live",
    },
    {
      label: "In Transit",
      value: (inTransitCount ?? 0).toLocaleString("en-PK"),
      icon: "truck",
      href: "/orders?status=in_transit",
      accent: "fulfillment",
      scope: "Live",
    },
    {
      label: "Delivered %",
      value: `${deliveredPct.toFixed(1)}%`,
      icon: "package",
      href: "/orders?status=delivered",
      accent: "fulfillment",
      scope: "Orders placed in period",
    },
    {
      label: "Return %",
      value: `${returnPct.toFixed(1)}%`,
      icon: "return",
      href: "/orders?status=returned",
      accent: "critical",
      scope: "Orders placed in period",
    },
    // Marketing
    {
      label: "Ad Spend",
      value: formatCurrency(adSpend),
      icon: "megaphone",
      href: "/ads",
      accent: "marketing",
      trend: computeTrend(adSpend, prevAdSpend, { neutral: true }),
      spark: spendRevenue.map((point) => point.spend),
    },
    {
      label: "True ROAS",
      value: trueRoas === null ? "—" : trueRoas.toFixed(2),
      icon: "roas",
      href: "/ads",
      accent: "marketing",
      trend:
        trueRoas !== null && prevTrueRoas !== null
          ? computeTrend(trueRoas, prevTrueRoas, { goodWhenUp: true })
          : null,
    },
    {
      label: "Open inbox",
      value: (openConversationCount ?? 0).toLocaleString("en-PK"),
      icon: "inbox",
      href: "/inbox?status=open",
      accent: "support",
      scope: `${unassignedConversationCount ?? 0} unassigned`,
      spark: messageVolume.map((point) => point.inbound),
    },
  ];

  const kpiCards: KpiCardEntry[] = kpis.map((kpi) => ({
    id: kpi.label,
    label: kpi.label,
    node: <KpiCard kpi={kpi} />,
  }));

  const performanceCards: PerformanceCardEntry[] = [
    {
      id: "delivered-revenue",
      label: "Delivered net sales trend",
      description: chartTrendDescription,
      accent: "sales",
      mark: "Revenue",
      icon: "money-bag",
      watermark: "SALES",
      span: "normal",
      badge: (
        <Badge variant="secondary" className="text-[10px] font-semibold uppercase tracking-wide">
          vs prev
        </Badge>
      ),
      node: <RevenueChart data={deliveredRevenueSeries} granularity={granularity} compact />,
      spotlightNode: <RevenueChart data={deliveredRevenueSeries} granularity={granularity} hero />,
    },
    {
      id: "order-velocity",
      label: "Order velocity",
      description: chartTrendDescription,
      accent: "fulfillment",
      mark: "Orders",
      icon: "cart",
      watermark: "PACE",
      span: "normal",
      node: <OrdersChart data={dailySeries} granularity={granularity} compact />,
      spotlightNode: <OrdersChart data={dailySeries} granularity={granularity} hero />,
    },
    {
      id: "marketing-efficiency",
      label: "Marketing efficiency",
      description: "Campaign spend against delivered net sales",
      accent: "marketing",
      mark: "Ads",
      icon: "megaphone",
      watermark: "ROAS",
      span: "normal",
      node: <SpendRevenueChart data={spendRevenue} compact />,
      spotlightNode: <SpendRevenueChart data={spendRevenue} hero />,
    },
    {
      id: "conversation-pulse",
      label: "Customer conversation pulse",
      description: "Inbound messages and team replies",
      accent: "support",
      mark: "Inbox",
      icon: "inbox",
      watermark: "CHAT",
      span: "normal",
      node: <MessageVolumeChart data={messageVolume} compact />,
      spotlightNode: <MessageVolumeChart data={messageVolume} hero />,
    },
    {
      id: "status-distribution",
      label: "Order status distribution",
      description: `Pipeline mix for orders created during ${resolvedRange.label.toLowerCase()}`,
      accent: "critical",
      mark: "Pipeline",
      icon: "chart",
      watermark: "MIX",
      span: "normal",
      node: <StatusFunnelChart data={funnel} compact />,
      spotlightNode: <StatusFunnelChart data={funnel} hero />,
    },
  ];

  const firstName = auth?.profile.full_name?.trim().split(/\s+/)[0] ?? "there";
  const pktHour = (new Date().getUTCHours() + 5) % 24;
  const greeting =
    pktHour < 5 ? "Good evening" : pktHour < 12 ? "Good morning" : pktHour < 17 ? "Good afternoon" : "Good evening";
  const todayLabel = new Date().toLocaleDateString("en-PK", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Karachi",
  });

  const revenueTrend = computeTrend(revenueDelivered, prevRevenue, { goodWhenUp: true });
  const insights = generateInsights({
    revenueChangePct: revenueTrend?.deltaPct ?? null,
    staleOrderCount: (staleOrders ?? []).length,
    failedAttemptCount: (failedAttempts ?? []).length,
    unreadConversationCount: (unreadConversations ?? []).length,
    lowStockCount: lowStock.length,
  });

  const queueCards: QueueCardData[] = [
    {
      id: "failed",
      icon: "warning" as const,
      title: "Failed delivery attempts",
      emptyLabel: "All caught up!",
      href: "/courier",
      count: (failedAttempts ?? []).length,
      priority: (failedAttempts ?? []).length > 0 ? 1 : 99,
      urgency: "critical" as const,
      items: (failedAttempts ?? []).slice(0, 3).map((shipment) => {
        const order = Array.isArray(shipment.orders) ? shipment.orders[0] : shipment.orders;
        return {
          id: shipment.order_id,
          href: `/orders/${shipment.order_id}`,
          primary: order?.order_number ?? shipment.order_id,
          secondary: `${order?.shipping_name ?? "—"} · ${order?.shipping_city ?? "—"}`,
          badge: <Badge className={STATUS_BADGE_CLASS.failed_attempt}>{shipment.courier}</Badge>,
        };
      }),
    },
    {
      id: "unread",
      icon: "inbox" as const,
      title: "Unread conversations",
      emptyLabel: "All caught up!",
      href: "/inbox",
      count: (unreadConversations ?? []).length,
      priority: (unreadConversations ?? []).length > 5 ? 1 : (unreadConversations ?? []).length > 0 ? 2 : 99,
      urgency: ((unreadConversations ?? []).length > 5 ? "critical" : "warning") as "critical" | "warning",
      items: (unreadConversations ?? []).slice(0, 3).map((conversation) => {
        const customer = Array.isArray(conversation.customers) ? conversation.customers[0] : conversation.customers;
        return {
          id: conversation.id,
          href: `/inbox?conversation=${conversation.id}`,
          primary: customer?.full_name ?? "Unknown customer",
          secondary: conversation.last_message_preview ?? conversation.channel,
          badge: <Badge variant="secondary">{conversation.unread_count}</Badge>,
        };
      }),
    },
    {
      id: "stale",
      icon: "timer" as const,
      title: "Awaiting confirmation > 12h",
      emptyLabel: "All caught up!",
      href: "/orders?status=new",
      count: (staleOrders ?? []).length,
      priority: (staleOrders ?? []).length > 20 ? 2 : (staleOrders ?? []).length > 0 ? 3 : 99,
      urgency: ((staleOrders ?? []).length > 10 ? "critical" : "warning") as "critical" | "warning",
      items: (staleOrders ?? []).slice(0, 3).map((order) => ({
        id: order.id,
        href: `/orders/${order.id}`,
        primary: order.order_number ?? order.id,
        secondary: order.shipping_name ?? "—",
        badge: <Badge variant="destructive">{ORDER_AGE_LABEL(order.created_at)}</Badge>,
      })),
    },
    {
      id: "stock",
      icon: "package" as const,
      title: "Low-stock variants",
      emptyLabel: "All caught up!",
      href: "/inventory",
      count: lowStock.length,
      priority: lowStock.length > 50 ? 3 : lowStock.length > 0 ? 4 : 99,
      urgency: "warning" as const,
      items: lowStock.slice(0, 3).map((item) => ({
        id: item.variantId,
        href: "/inventory",
        primary: item.productTitle,
        secondary: item.variantLabel,
        badge: (
          <Badge variant="destructive">
            {item.available} / {item.reorderPoint}
          </Badge>
        ),
      })),
    },
    {
      id: "cod",
      icon: "coins" as const,
      title: "Unsettled COD per courier",
      emptyLabel: "All caught up!",
      href: "/courier",
      count: unsettledByCourier.size,
      priority: 5,
      urgency: "info" as const,
      items: Array.from(unsettledByCourier.entries()).slice(0, 3).map(([courier, total]) => ({
        id: courier,
        href: "/courier",
        primary: courier,
        secondary: "Awaiting settlement",
        badge: <Badge variant="secondary">{formatCurrency(total)}</Badge>,
      })),
    },
  ].sort((a, b) => a.priority - b.priority);

  return (
    <div className="space-y-5">
      <DashboardBrandHeader
        appName={branding.appName}
        tagline={branding.tagline}
        logoUrl={branding.logoUrl}
        logoSizePx={branding.dashboardLogoSizePx}
      />

      <DashboardInsightsStrip insights={insights} />

      <div className="dashboard-command-hero dash-item flex flex-wrap items-end justify-between gap-4 pb-1">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-[1.25rem]">Dashboard</h1>
            <span className="hidden text-sm text-muted-foreground sm:inline">
              {greeting}, {firstName}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            {todayLabel} · PKT · {resolvedRange.label} · {trendHint}
            {previousComparisonLabel ? ` · ${trendPeriodHint}` : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DashboardRangeSelector range={range} from={fromDate} to={toDate} />
        </div>
      </div>

      <DashboardTopFeaturedRow kpiCards={kpiCards} performanceCards={performanceCards} />

      <CustomizableKpiGrid cards={kpiCards} />

      <CustomizablePerformanceGrid cards={performanceCards} />

      <section className="dash-item space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-foreground">Today&apos;s command queue</h2>
            <p className="text-sm text-muted-foreground">Live operations requiring your attention</p>
          </div>
          <Badge variant="secondary" className="gap-1.5 bg-primary/10 text-primary hover:bg-primary/10">
            <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden />
            Live
          </Badge>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {queueCards.map((queue) => (
            <ActionListCard
              key={queue.id}
              icon={queue.icon}
              title={queue.title}
              emptyLabel={queue.emptyLabel}
              count={queue.count}
              href={queue.href}
              urgency={queue.count > 0 ? queue.urgency : "info"}
            >
              {queue.items.map((item) => (
                <ActionListItem
                  key={item.id}
                  href={item.href}
                  primary={item.primary}
                  secondary={item.secondary}
                  badge={item.badge}
                />
              ))}
            </ActionListCard>
          ))}
        </div>
      </section>
    </div>
  );
}

function ORDER_AGE_LABEL(createdAt: string): string {
  const hours = Math.floor((Date.now() - new Date(createdAt).getTime()) / (60 * 60 * 1000));
  return `${hours}h`;
}

interface Trend {
  /** Signed percentage change vs. the previous period. */
  deltaPct: number;
  /** True when the change is an increase. */
  up: boolean;
  /** True when the change is a *good* thing (drives green vs. red). */
  good: boolean;
  /** When set, the metric is direction-neutral (e.g. ad spend) — rendered grey. */
  neutral?: boolean;
}

type AccentKey = "sales" | "fulfillment" | "support" | "marketing" | "critical";

/**
 * KPI category accents — drive ticket border/watermark via --stat-accent.
 * Maps to theme chart tokens so every theme family stays coherent.
 */
const ACCENT: Record<AccentKey, { chip: string; spark: string; mark: string }> = {
  sales: {
    chip: "kpi-icon-sales",
    spark: "hsl(var(--chart-1))",
    mark: "Sales",
  },
  fulfillment: {
    chip: "kpi-icon-fulfillment",
    spark: "hsl(var(--chart-3))",
    mark: "Ops",
  },
  support: {
    chip: "kpi-icon-support",
    spark: "hsl(var(--chart-2))",
    mark: "Inbox",
  },
  marketing: {
    chip: "kpi-icon-marketing",
    spark: "hsl(var(--chart-4))",
    mark: "Ads",
  },
  critical: {
    chip: "kpi-icon-critical",
    spark: "hsl(var(--chart-5))",
    mark: "Risk",
  },
};

interface Kpi {
  label: string;
  value: string;
  icon: CartoonIconName;
  href: string;
  accent: AccentKey;
  trend?: Trend | null;
  spark?: number[];
  scope?: string;
}

/** Compact watermark word from a KPI label (e.g. "Revenue (delivered)" → "REVENUE"). */
function kpiWatermark(label: string): string {
  const base = label.split("(")[0]?.trim() ?? label;
  const word = base.split(/\s+/)[0] ?? label;
  return word.replace(/[^a-zA-Z0-9%]/g, "").slice(0, 10).toUpperCase() || "KPI";
}

/** A single KPI ticket: framed border, category mark, watermark, optional sparkline. */
function KpiCard({ kpi }: { kpi: Kpi }) {
  const accent = ACCENT[kpi.accent];
  const hasSpark = (kpi.spark?.length ?? 0) > 1;
  const watermark = kpiWatermark(kpi.label);
  const sparkTone =
    kpi.accent === "sales"
      ? "sales"
      : kpi.accent === "marketing"
        ? "marketing"
        : kpi.accent === "critical"
          ? "critical"
          : kpi.accent === "support"
            ? "support"
            : "fulfillment";
  return (
    <Link
      href={kpi.href}
      className="block h-full rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      aria-label={`${kpi.label}: ${kpi.value}${kpi.trend ? `, ${kpi.trend.up ? "up" : "down"} ${Math.abs(kpi.trend.deltaPct).toFixed(0)} percent vs previous period` : ""}`}
      data-dashboard-kpi
      data-kpi-label={kpi.label}
      data-kpi-value={kpi.value}
    >
      <Card
        className={cn(
          "stat-card",
          DASHBOARD_KPI_TILE_CARD_CLASS,
          !hasSpark && "dashboard-kpi-tile--compact",
        )}
        data-accent={kpi.accent}
      >
        <span className="stat-card-watermark" aria-hidden="true">
          {watermark}
        </span>
        <CardHeader className="stat-card-body space-y-2 p-3 pb-1 pt-4 sm:p-4 sm:pb-2 sm:pt-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <span className="stat-card-mark">{accent.mark}</span>
              <CardDescription className="stat-card-label text-[11px] uppercase tracking-wide sm:text-xs">
                {kpi.label}
              </CardDescription>
            </div>
            <span
              className={cn(
                "kpi-icon-tile flex h-7 w-7 shrink-0 items-center justify-center rounded-md sm:h-8 sm:w-8",
                accent.chip,
              )}
            >
              <CartoonIcon name={kpi.icon} size={16} />
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <CardTitle className="stat-card-value text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
              {kpi.value}
            </CardTitle>
            {kpi.trend ? <TrendPill trend={kpi.trend} /> : null}
            {kpi.scope ? (
              <span className="rounded-md border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {kpi.scope}
              </span>
            ) : null}
          </div>
        </CardHeader>
        {hasSpark ? (
          <CardContent className="stat-card-body mt-auto px-3 pb-3 pt-0 sm:px-4 sm:pb-4">
            <KpiSparkline id={kpi.label} data={kpi.spark!} tone={sparkTone} compact />
          </CardContent>
        ) : null}
      </Card>
    </Link>
  );
}

/**
 * Computes the period-over-period change for a KPI. Returns null when there is
 * no comparable previous value (avoids "∞%") or when the change is negligible.
 */
function computeTrend(
  current: number,
  previous: number,
  opts: { goodWhenUp?: boolean; neutral?: boolean },
): Trend | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  const deltaPct = ((current - previous) / previous) * 100;
  if (Math.abs(deltaPct) < 0.5) return null;
  return {
    deltaPct,
    up: deltaPct > 0,
    good: opts.neutral ? false : deltaPct > 0 === (opts.goodWhenUp ?? true),
    neutral: opts.neutral,
  };
}

/** Small coloured pill showing a KPI's change vs. the previous period. */
function TrendPill({ trend }: { trend: Trend }) {
  const Arrow = trend.up ? ArrowUpRightIcon : ArrowDownRightIcon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-semibold",
        trend.neutral
          ? "bg-muted text-muted-foreground"
          : trend.good
            ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400"
            : "bg-red-50 text-red-600 dark:bg-red-950 dark:text-red-400",
      )}
      title="vs. previous period"
    >
      <Arrow className="h-3 w-3" />
      {Math.abs(trend.deltaPct).toFixed(0)}%
    </span>
  );
}

/** Pulsing placeholder shown while the dashboard data resolves (spec 6.1). */
function DashboardSkeleton() {
  return (
    <div className="dashboard-skeleton space-y-5">
      <div className="h-16 animate-pulse rounded-lg border bg-muted/60" />
      <div className="space-y-2">
        <div className="h-6 w-40 animate-pulse rounded-md bg-muted" />
        <div className="h-4 w-72 animate-pulse rounded bg-muted" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-lg border bg-card" />
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-48 animate-pulse rounded-lg border bg-card" />
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className={cn(
              "h-[220px] animate-pulse rounded-lg border bg-card",
              i === 0 && "sm:col-span-2 xl:col-span-2",
              i === 4 && "sm:col-span-2 xl:col-span-3",
            )}
          />
        ))}
      </div>
    </div>
  );
}

interface QueueCardData {
  id: string;
  icon: CartoonIconName;
  title: string;
  emptyLabel: string;
  href: string;
  count: number;
  priority: number;
  urgency: "critical" | "warning" | "info";
  items: {
    id: string;
    href: string;
    primary: string;
    secondary: string;
    badge: ReactNode;
  }[];
}

function ActionListCard({
  icon,
  title,
  emptyLabel,
  children,
  count,
  href,
  urgency = "info",
}: {
  icon: CartoonIconName;
  title: string;
  emptyLabel: string;
  children: ReactNode;
  count: number;
  href: string;
  urgency?: "critical" | "warning" | "info";
}) {
  const items = Array.isArray(children) ? children : [children];
  const isEmpty = items.flat().filter(Boolean).length === 0;
  const overflow = Math.max(0, count - items.flat().filter(Boolean).length);
  return (
    <Card
      className={cn(
        "queue-card dashboard-tile-card overflow-hidden",
        !isEmpty && urgency === "critical" && "queue-card-critical",
        !isEmpty && urgency === "warning" && "queue-card-warning",
      )}
    >
      <CardHeader className="flex-row items-center justify-between space-y-0 border-b p-3 px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cn(
              "queue-icon-tile flex h-6 w-6 shrink-0 items-center justify-center",
              urgency === "critical"
                ? "queue-icon-critical"
                : urgency === "warning"
                  ? "queue-icon-warning"
                  : "queue-icon-info",
            )}
          >
            <CartoonIcon name={icon} size={16} />
          </span>
          <CardTitle className="truncate text-sm font-semibold">{title}</CardTitle>
        </div>
        <Badge
          variant="secondary"
          className={cn(
            "tabular-nums",
            count > 0 && urgency === "critical" && "bg-destructive/10 text-destructive hover:bg-destructive/10",
          )}
        >
          {count}
        </Badge>
      </CardHeader>
      <CardContent className="p-0">
        {isEmpty ? (
          <div className="flex min-h-[10rem] flex-col items-center justify-center gap-2 py-6 text-center">
            <CartoonIcon name="check" size={20} />
            <p className="text-sm text-muted-foreground">{emptyLabel}</p>
          </div>
        ) : (
          <>
            <ul>{children}</ul>
            {overflow > 0 || count > 0 ? (
              <Link
                href={href}
                className="flex items-center gap-1 border-t px-4 py-3 text-sm font-medium text-primary hover:underline"
              >
                {overflow > 0 ? `+ ${overflow} more` : "View all"}
                <CaretRightIcon size={15} weight="bold" className="action-caret" />
              </Link>
            ) : null}
          </>
        )}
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
        className="group flex items-center justify-between gap-2 border-t px-4 py-3 text-sm transition-colors first:border-t-0 hover:bg-muted/70"
      >
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{primary}</p>
          <p className="truncate text-xs text-muted-foreground">{secondary}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {badge}
          <CaretRightIcon
            size={15}
            weight="bold"
            className="action-caret text-muted-foreground opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-100"
          />
        </div>
      </Link>
    </li>
  );
}
