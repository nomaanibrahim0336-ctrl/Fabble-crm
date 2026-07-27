import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Megaphone,
  PackageCheck,
  RotateCcw,
  ShoppingCart,
  TrendingUp,
  Truck,
  Wallet,
  type LucideIcon,
} from "lucide-react";

import { can } from "@fabble/shared";

import { NavControls } from "@/components/layout/nav-controls";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

import {
  KpiSparkline,
  OrdersChart,
  RevenueChart,
  SpendRevenueChart,
  StatusFunnelChart,
} from "./dashboard-charts-lazy";
import { buildDailySeries, buildFunnel, buildSpendRevenue, formatCurrency, resolveDateRange } from "./dashboard-data";
import { CustomizableKpiGrid, type KpiCardEntry } from "./dashboard-kpi-grid";
import { DashboardWorkerBanner } from "./dashboard-worker-banner";
import { DashboardRangeSelector, type DashboardGranularity, type DashboardRange } from "./dashboard-range";
import { STATUS_BADGE_CLASS } from "./orders/orders-table";

export const metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

const GRANULARITY_LABEL: Record<DashboardGranularity, string> = { day: "day", month: "month", year: "year" };

const PENDING_CONFIRMATION_STATUSES = ["new", "confirming"];
const IN_TRANSIT_STATUSES = ["booked", "in_transit", "out_for_delivery"];
const DEFAULT_REORDER_POINT = 10;

interface DashboardPageProps {
  searchParams?: { range?: string; from?: string; to?: string; granularity?: string };
}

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
  const range: DashboardRange =
    searchParams.range === "today" || searchParams.range === "30d" || searchParams.range === "custom"
      ? searchParams.range
      : "7d";
  const { fromISO, toISO, fromDate, toDate } = resolveDateRange(range, searchParams.from, searchParams.to);
  const granularity: DashboardGranularity =
    searchParams.granularity === "month" || searchParams.granularity === "year" ? searchParams.granularity : "day";

  // Previous equal-length window, immediately preceding the selected one, used
  // for the KPI trend pills (e.g. "↑ 12% vs the prior period").
  const dayMs = 24 * 60 * 60 * 1000;
  const spanMs = new Date(toISO).getTime() - new Date(fromISO).getTime();
  const prevFromISO = new Date(new Date(fromISO).getTime() - spanMs).toISOString();
  const prevToISO = fromISO;
  const fromDateMs = new Date(`${fromDate}T00:00:00.000Z`).getTime();
  const toDateMs = new Date(`${toDate}T00:00:00.000Z`).getTime();
  const spanDays = Math.max(1, Math.round((toDateMs - fromDateMs) / dayMs) + 1);
  const prevToDate = new Date(fromDateMs - dayMs).toISOString().slice(0, 10);
  const prevFromDate = new Date(fromDateMs - spanDays * dayMs).toISOString().slice(0, 10);

  const supabase = createClient();
  const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

  const [
    auth,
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
    { data: prevOrders },
    { data: prevDeliveredShipments },
    { data: prevAdInsights },
  ] = await Promise.all([
    getCurrentProfile(),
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
    supabase
      .from("orders")
      .select("id, status, total, created_at")
      .gte("created_at", prevFromISO)
      .lt("created_at", prevToISO),
    supabase
      .from("shipments")
      .select("cod_amount")
      .eq("status", "delivered")
      .gte("delivered_at", prevFromISO)
      .lt("delivered_at", prevToISO),
    supabase
      .from("ad_insights_daily")
      .select("spend")
      .eq("level", "campaign")
      .gte("date", prevFromDate)
      .lte("date", prevToDate),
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

  // Previous-period equivalents for the trend pills.
  const prevOrdersArr = prevOrders ?? [];
  const prevTotalOrders = prevOrdersArr.length;
  const prevRevenue = (prevDeliveredShipments ?? []).reduce((sum, s) => sum + (s.cod_amount ?? 0), 0);
  const prevAdSpend = (prevAdInsights ?? []).reduce((sum, row) => sum + (row.spend ?? 0), 0);
  const prevTrueRoas = prevAdSpend > 0 ? prevRevenue / prevAdSpend : null;

  const dailySeries = buildDailySeries(orders, granularity);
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

  const kpis: Kpi[] = [
    // Sales (blue)
    {
      label: "Revenue (delivered)",
      value: formatCurrency(revenueDelivered),
      Icon: Wallet,
      href: "/orders?status=delivered",
      accent: "blue",
      trend: computeTrend(revenueDelivered, prevRevenue, { goodWhenUp: true }),
      spark: spendRevenue.map((point) => point.revenue),
    },
    {
      label: "Orders",
      value: totalOrders.toLocaleString("en-PK"),
      Icon: ShoppingCart,
      href: "/orders",
      accent: "blue",
      trend: computeTrend(totalOrders, prevTotalOrders, { goodWhenUp: true }),
      spark: dailySeries.map((point) => point.orders),
    },
    // Fulfilment (violet)
    {
      label: "Pending Confirmations",
      value: (pendingConfirmationCount ?? 0).toLocaleString("en-PK"),
      Icon: Clock,
      href: "/orders?status=new",
      accent: "violet",
    },
    {
      label: "In Transit",
      value: (inTransitCount ?? 0).toLocaleString("en-PK"),
      Icon: Truck,
      href: "/orders?status=in_transit",
      accent: "violet",
    },
    {
      label: "Delivered %",
      value: `${deliveredPct.toFixed(1)}%`,
      Icon: PackageCheck,
      href: "/orders?status=delivered",
      accent: "violet",
    },
    {
      label: "Return %",
      value: `${returnPct.toFixed(1)}%`,
      Icon: RotateCcw,
      href: "/orders?status=returned",
      accent: "violet",
    },
    // Marketing (amber)
    {
      label: "Ad Spend",
      value: formatCurrency(adSpend),
      Icon: Megaphone,
      href: "/ads",
      accent: "amber",
      trend: computeTrend(adSpend, prevAdSpend, { neutral: true }),
      spark: spendRevenue.map((point) => point.spend),
    },
    {
      label: "True ROAS",
      value: trueRoas === null ? "—" : trueRoas.toFixed(2),
      Icon: TrendingUp,
      href: "/ads",
      accent: "amber",
      trend:
        trueRoas !== null && prevTrueRoas !== null
          ? computeTrend(trueRoas, prevTrueRoas, { goodWhenUp: true })
          : null,
    },
  ];

  const kpiCards: KpiCardEntry[] = kpis.map((kpi) => ({
    id: kpi.label,
    label: kpi.label,
    node: <KpiCard kpi={kpi} />,
  }));

  const firstName = auth?.profile.full_name?.trim().split(/\s+/)[0] ?? "there";
  const showWorkerBanner = auth != null && can(auth.profile.role, "integrations.manage");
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

  return (
    <div className="space-y-6">
      <div
        className="dash-item relative flex flex-wrap items-end justify-between gap-4 overflow-hidden rounded-xl border border-border/60 p-5"
        style={{
          animationDelay: "0ms",
          backgroundImage:
            "linear-gradient(135deg, rgba(37,99,235,0.07), rgba(59,130,246,0.02)), radial-gradient(60% 80% at 100% 0%, rgba(37,99,235,0.10), transparent 70%)",
        }}
      >
        <div className="relative space-y-1">
          <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
            {greeting}, {firstName} <span aria-hidden="true">👋</span>
          </h1>
          <p className="text-sm text-muted-foreground">
            {todayLabel} · Here&apos;s how your store is doing.
          </p>
        </div>
        <div className="relative flex items-center gap-2">
          <DashboardRangeSelector range={range} granularity={granularity} from={fromDate} to={toDate} />
          {/* Hidden on mobile — the app's mobile topbar already shows these. */}
          <NavControls className="hidden lg:flex" />
          <ThemeToggle />
        </div>
      </div>

      {showWorkerBanner ? <DashboardWorkerBanner /> : null}

      <CustomizableKpiGrid cards={kpiCards} />

      <div className="dash-item grid gap-4 lg:grid-cols-2" style={{ animationDelay: "260ms" }}>
        <Card className="hover-lift">
          <CardHeader>
            <CardTitle className="text-base">Orders by {GRANULARITY_LABEL[granularity]}</CardTitle>
          </CardHeader>
          <CardContent>
            <OrdersChart data={dailySeries} granularity={granularity} />
          </CardContent>
        </Card>
        <Card className="hover-lift">
          <CardHeader>
            <CardTitle className="text-base">Revenue by {GRANULARITY_LABEL[granularity]}</CardTitle>
          </CardHeader>
          <CardContent>
            <RevenueChart data={dailySeries} granularity={granularity} />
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

      <div
        className="dash-item grid gap-4 lg:grid-cols-2 xl:grid-cols-3"
        style={{ animationDelay: "340ms" }}
      >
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

type AccentKey = "blue" | "violet" | "amber";

/**
 * KPI category accents — same colour groups adjacent cards (Sales = blue,
 * Fulfilment = violet, Marketing = amber). `border` overrides the stat-card's
 * default blue rule; `chip` tints the icon; `spark` colours the sparkline.
 */
const ACCENT: Record<AccentKey, { chip: string; border: string; spark: string }> = {
  blue: {
    chip: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
    border: "#2563eb",
    spark: "#2563eb",
  },
  violet: {
    chip: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
    border: "#7c3aed",
    spark: "#7c3aed",
  },
  amber: {
    chip: "bg-amber-500/10 text-amber-600 dark:text-amber-500",
    border: "#d97706",
    spark: "#d97706",
  },
};

interface Kpi {
  label: string;
  value: string;
  Icon: LucideIcon;
  href: string;
  accent: AccentKey;
  trend?: Trend | null;
  spark?: number[];
}

/** A single KPI card: tinted icon chip, large value, optional trend + sparkline. */
function KpiCard({ kpi }: { kpi: Kpi }) {
  const Icon = kpi.Icon;
  const accent = ACCENT[kpi.accent];
  const hasSpark = (kpi.spark?.length ?? 0) > 1;
  return (
    <Link
      href={kpi.href}
      className="block h-full rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <Card className="stat-card h-full" style={{ borderLeftColor: accent.border }}>
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wide">
              {kpi.label}
            </CardDescription>
            <span
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                accent.chip,
              )}
            >
              <Icon className="h-[18px] w-[18px]" />
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
            <CardTitle className="text-3xl font-bold tracking-tight text-foreground">
              {kpi.value}
            </CardTitle>
            {kpi.trend ? <TrendPill trend={kpi.trend} /> : null}
          </div>
        </CardHeader>
        {hasSpark ? (
          <CardContent className="pt-1">
            <KpiSparkline id={kpi.label} data={kpi.spark!} color={accent.spark} />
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
  const Arrow = trend.up ? ArrowUpRight : ArrowDownRight;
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
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="h-8 w-64 animate-pulse rounded-md bg-muted" />
        <div className="h-4 w-80 animate-pulse rounded bg-muted" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-lg border bg-card" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-[312px] animate-pulse rounded-lg border bg-card" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-40 animate-pulse rounded-lg border bg-card" />
        ))}
      </div>
    </div>
  );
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
        {isEmpty ? (
          <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50 text-emerald-500 dark:bg-emerald-950 dark:text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </span>
            <p className="text-sm text-muted-foreground">{emptyLabel}</p>
          </div>
        ) : (
          <ul className="space-y-2">{children}</ul>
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
