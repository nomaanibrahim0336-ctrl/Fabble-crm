import type { SpendRevenuePoint } from "../dashboard-charts";

/** Order statuses counted as "returned" for the True ROAS cost deduction (spec 5.2). */
export const RETURNED_ORDER_STATUSES = ["returning", "returned", "refunded"];

export interface CampaignRow {
  id: string;
  ad_account_id: string | null;
  meta_campaign_id: string | null;
  name: string | null;
  objective: string | null;
  status: string | null;
  daily_budget: number | null;
}

export interface AdInsightRow {
  date: string;
  campaign_id: string | null;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  purchases: number | null;
  purchase_value: number | null;
  messaging_conversations: number | null;
}

export interface OrderAttributionRow {
  id: string;
  status: string;
  total: number | null;
  attribution: Record<string, unknown> | null;
}

export interface DeliveredShipmentRow {
  order_id: string;
  cod_amount: number | null;
  delivered_at: string;
}

export interface ReturnedOrderCostRow {
  order_id: string;
  cost: number;
}

/**
 * Matches an order's attribution payload to a campaign: by Meta campaign id
 * (`fb_campaign_id`) first, falling back to a case-insensitive
 * `utm_campaign` <-> campaign name match (spec 5.2).
 */
export function matchCampaignId(
  attribution: Record<string, unknown> | null | undefined,
  campaigns: CampaignRow[],
): string | null {
  if (!attribution) return null;

  const fbCampaignId = attribution["fb_campaign_id"];
  if (typeof fbCampaignId === "string" && fbCampaignId) {
    const byMetaId = campaigns.find((c) => c.meta_campaign_id === fbCampaignId);
    if (byMetaId) return byMetaId.id;
  }

  const utmCampaign = attribution["utm_campaign"];
  if (typeof utmCampaign === "string" && utmCampaign) {
    const byName = campaigns.find((c) => c.name?.toLowerCase() === utmCampaign.toLowerCase());
    if (byName) return byName.id;
  }

  return null;
}

export interface CampaignMetrics {
  campaignId: string;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  purchaseValue: number;
  messagingConversations: number;
  deliveredRevenue: number;
  returnedOrderCosts: number;
  metaRoas: number | null;
  trueRoas: number | null;
}

/**
 * Builds per-campaign metrics for the `/ads` table (spec 5.2 / 6.6):
 * spend/CTR/CPM-derived figures from `ad_insights_daily`, plus delivered
 * revenue and returned-order costs joined via `orders.attribution` for True
 * ROAS.
 */
export function buildCampaignMetrics(
  campaigns: CampaignRow[],
  insights: AdInsightRow[],
  orders: OrderAttributionRow[],
  deliveredShipments: DeliveredShipmentRow[],
  returnedOrderCosts: ReturnedOrderCostRow[],
): Map<string, CampaignMetrics> {
  const metrics = new Map<string, CampaignMetrics>();
  for (const campaign of campaigns) {
    metrics.set(campaign.id, {
      campaignId: campaign.id,
      spend: 0,
      impressions: 0,
      clicks: 0,
      purchases: 0,
      purchaseValue: 0,
      messagingConversations: 0,
      deliveredRevenue: 0,
      returnedOrderCosts: 0,
      metaRoas: null,
      trueRoas: null,
    });
  }

  for (const row of insights) {
    if (!row.campaign_id) continue;
    const m = metrics.get(row.campaign_id);
    if (!m) continue;
    m.spend += row.spend ?? 0;
    m.impressions += row.impressions ?? 0;
    m.clicks += row.clicks ?? 0;
    m.purchases += row.purchases ?? 0;
    m.purchaseValue += row.purchase_value ?? 0;
    m.messagingConversations += row.messaging_conversations ?? 0;
  }

  const campaignByOrderId = new Map<string, string>();
  for (const order of orders) {
    const campaignId = matchCampaignId(order.attribution, campaigns);
    if (campaignId) campaignByOrderId.set(order.id, campaignId);
  }

  for (const shipment of deliveredShipments) {
    const campaignId = campaignByOrderId.get(shipment.order_id);
    if (!campaignId) continue;
    const m = metrics.get(campaignId);
    if (!m) continue;
    m.deliveredRevenue += shipment.cod_amount ?? 0;
  }

  for (const row of returnedOrderCosts) {
    const campaignId = campaignByOrderId.get(row.order_id);
    if (!campaignId) continue;
    const m = metrics.get(campaignId);
    if (!m) continue;
    m.returnedOrderCosts += row.cost;
  }

  for (const m of metrics.values()) {
    m.metaRoas = m.spend > 0 ? m.purchaseValue / m.spend : null;
    m.trueRoas = m.spend > 0 ? (m.deliveredRevenue - m.returnedOrderCosts) / m.spend : null;
  }

  return metrics;
}

/** Daily spend vs delivered revenue across all campaigns (drill-down chart, spec 6.6). */
export function buildCampaignSpendRevenue(
  campaignId: string,
  insights: AdInsightRow[],
  orders: OrderAttributionRow[],
  deliveredShipments: DeliveredShipmentRow[],
  campaigns: CampaignRow[],
): SpendRevenuePoint[] {
  const byDate = new Map<string, { spend: number; revenue: number }>();

  for (const row of insights) {
    if (row.campaign_id !== campaignId) continue;
    const entry = byDate.get(row.date) ?? { spend: 0, revenue: 0 };
    entry.spend += row.spend ?? 0;
    byDate.set(row.date, entry);
  }

  const orderIdsForCampaign = new Set(
    orders.filter((order) => matchCampaignId(order.attribution, campaigns) === campaignId).map((o) => o.id),
  );
  for (const shipment of deliveredShipments) {
    if (!orderIdsForCampaign.has(shipment.order_id)) continue;
    const date = shipment.delivered_at.slice(0, 10);
    const entry = byDate.get(date) ?? { spend: 0, revenue: 0 };
    entry.revenue += shipment.cod_amount ?? 0;
    byDate.set(date, entry);
  }

  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { spend, revenue }]) => ({ date, spend, revenue }));
}
