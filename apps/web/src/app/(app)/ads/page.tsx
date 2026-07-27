import Link from "next/link";
import { Megaphone } from "lucide-react";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { formatCurrency, resolveDateRange } from "../dashboard-data";
import { DashboardRangeSelector, type DashboardRange } from "../dashboard-range";
import {
  buildCampaignMetrics,
  RETURNED_ORDER_STATUSES,
  type AdInsightRow,
  type CampaignRow,
  type DeliveredShipmentRow,
  type OrderAttributionRow,
  type ReturnedOrderCostRow,
} from "./ads-data";
import { AdsTable } from "./ads-table";

export const metadata = { title: "Meta Ads" };
export const dynamic = "force-dynamic";

interface AdsPageProps {
  searchParams?: { range?: string; from?: string; to?: string };
}

interface OrderItemCostRow {
  order_id: string;
  quantity: number | null;
  variants: { cost: number | null } | { cost: number | null }[] | null;
}

/** Meta Ads campaign performance, controls and True ROAS (spec 5.2 / 6.6). */
export default async function AdsPage({ searchParams = {} }: AdsPageProps) {
  const auth = await getCurrentProfile();
  // (app)/layout.tsx already redirected anonymous visitors.
  if (!auth) return null;

  const canWrite = can(auth.profile.role, "ads.write");

  const supportedRanges: DashboardRange[] = [
    "today",
    "yesterday",
    "7d",
    "30d",
    "90d",
    "mtd",
    "previousMonth",
    "ytd",
    "custom",
  ];
  const range: DashboardRange = supportedRanges.includes(searchParams.range as DashboardRange)
    ? (searchParams.range as DashboardRange)
    : "7d";
  const { fromISO, toISO, fromDate, toDate } = resolveDateRange(range, searchParams.from, searchParams.to);

  const supabase = createClient();

  const { data: integration } = await supabase
    .from("integrations")
    .select("status")
    .eq("provider", "meta_ads")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ status: string }>();

  const connected = integration?.status === "connected";

  const [
    { data: campaignRows },
    { data: insightRows },
    { data: orderRows },
    { data: deliveredShipments },
  ] = await Promise.all([
    supabase
      .from("campaigns")
      .select("id, ad_account_id, meta_campaign_id, name, objective, status, daily_budget")
      .returns<CampaignRow[]>(),
    supabase
      .from("ad_insights_daily")
      .select("date, campaign_id, spend, impressions, clicks, purchases, purchase_value, messaging_conversations")
      .eq("level", "campaign")
      .gte("date", fromDate)
      .lte("date", toDate)
      .returns<AdInsightRow[]>(),
    supabase
      .from("orders")
      .select("id, status, total, attribution")
      .not("attribution", "is", null)
      .returns<OrderAttributionRow[]>(),
    supabase
      .from("shipments")
      .select("order_id, cod_amount, delivered_at")
      .eq("status", "delivered")
      .gte("delivered_at", fromISO)
      .lt("delivered_at", toISO)
      .returns<DeliveredShipmentRow[]>(),
  ]);

  const campaigns = campaignRows ?? [];
  const orders = orderRows ?? [];

  // Returned-order costs (spec 5.2 True ROAS): sum of variant `cost` *
  // quantity for orders that returned/refunded within this range.
  const returnedOrderIds = orders
    .filter((order) => RETURNED_ORDER_STATUSES.includes(order.status))
    .map((order) => order.id);

  let returnedOrderCosts: ReturnedOrderCostRow[] = [];
  if (returnedOrderIds.length > 0) {
    const { data: returnedUpdated } = await supabase
      .from("orders")
      .select("id")
      .in("id", returnedOrderIds)
      .gte("updated_at", fromISO)
      .lt("updated_at", toISO)
      .returns<{ id: string }[]>();
    const inRangeIds = new Set((returnedUpdated ?? []).map((o) => o.id));

    if (inRangeIds.size > 0) {
      const { data: items } = await supabase
        .from("order_items")
        .select("order_id, quantity, variants(cost)")
        .in("order_id", Array.from(inRangeIds))
        .returns<OrderItemCostRow[]>();

      const costByOrder = new Map<string, number>();
      for (const item of items ?? []) {
        const variant = Array.isArray(item.variants) ? item.variants[0] : item.variants;
        const cost = variant?.cost ?? 0;
        const quantity = item.quantity ?? 0;
        costByOrder.set(item.order_id, (costByOrder.get(item.order_id) ?? 0) + cost * quantity);
      }
      returnedOrderCosts = Array.from(costByOrder.entries()).map(([order_id, cost]) => ({ order_id, cost }));
    }
  }

  const metrics = buildCampaignMetrics(
    campaigns,
    insightRows ?? [],
    orders,
    deliveredShipments ?? [],
    returnedOrderCosts,
  );

  const totalSpend = Array.from(metrics.values()).reduce((sum, m) => sum + m.spend, 0);
  const totalDelivered = Array.from(metrics.values()).reduce((sum, m) => sum + m.deliveredRevenue, 0);
  const totalReturnedCosts = Array.from(metrics.values()).reduce((sum, m) => sum + m.returnedOrderCosts, 0);
  const overallTrueRoas = totalSpend > 0 ? (totalDelivered - totalReturnedCosts) / totalSpend : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader title="Meta Ads" description="Campaign performance, spend vs delivered revenue, and outbound controls (spec 5.2)." icon={Megaphone} accent="rose" />
        <DashboardRangeSelector range={range} from={fromDate} to={toDate} />
      </div>

      {!connected && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Meta Ads not connected</CardTitle>
            <CardDescription>
              Connect a Meta (Facebook) Ads account in{" "}
              <Link href="/settings/integrations" className="underline">
                Settings → Integrations
              </Link>{" "}
              to see campaign spend, performance and True ROAS here.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {connected && (
        <>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Ad Spend</CardDescription>
                <CardTitle>{formatCurrency(totalSpend)}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Delivered Revenue</CardDescription>
                <CardTitle>{formatCurrency(totalDelivered)}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Returned Order Costs</CardDescription>
                <CardTitle>{formatCurrency(totalReturnedCosts)}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>True ROAS</CardDescription>
                <CardTitle>{overallTrueRoas === null ? "—" : overallTrueRoas.toFixed(2)}</CardTitle>
              </CardHeader>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Campaigns</CardTitle>
              <CardDescription>
                Spend, CTR, CPM and ROAS for {fromDate} to {toDate}. True ROAS uses delivered revenue minus the cost
                of returned orders, matched to campaigns via order attribution.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AdsTable
                campaigns={campaigns}
                metrics={Array.from(metrics.values())}
                insights={insightRows ?? []}
                orders={orders}
                deliveredShipments={deliveredShipments ?? []}
                canWrite={canWrite}
              />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
